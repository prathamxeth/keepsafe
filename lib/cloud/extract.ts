// Worker-safe extraction path. It handles text, HTML and text-layer PDFs without pdfjs workers,
// native canvas or tesseract. Image/scanned-PDF OCR is intentionally reported as unavailable in a
// Worker rather than importing native/worker files. The local runtime keeps lib/extraction/extract.
import { computeBalanceDelta, computeConfidence } from '@/lib/extraction/confidence';
import { computeDeadlines } from '@/lib/deadlines';
import { cloudNormalizeWhitespace, cloudText } from './text';
import { parseReceipt } from '@/lib/extraction/parsers';
import { detectType, type DetectedType } from '@/lib/extraction/detectType';
import type { ExtractedReceipt } from '@/lib/extraction/types';
import { validateExtraction } from '@/lib/extraction/validate';
import type { ValidatedReceipt } from '@/lib/ingest/persistReceipt';

export type CloudExtract = { status: 'ok'; extracted: ExtractedReceipt; validated: ValidatedReceipt; template: string | null; text: string } | { status: 'rejected'; reason: string } | { status: 'failed'; reason: string };

function decodePdfLiteral(value: string): string {
  return value.replace(/\\([nrtbf()\\])/g, (_, c: string) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' })[c] ?? c).replace(/\\([0-7]{1,3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}

function pdfOperatorText(source: string): string[] {
  const parts: string[] = [];
  for (const match of source.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) parts.push(decodePdfLiteral(match[1]));
  for (const match of source.matchAll(/\[([^\]]+)\]\s*TJ/g)) {
    for (const part of match[1].matchAll(/\((?:\\.|[^\\)])*\)/g)) parts.push(decodePdfLiteral(part[0].slice(1, -1)));
  }
  for (const match of source.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
    const hex = match[1];
    let text = '';
    for (let i = 0; i + 1 < hex.length; i += 2) text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    parts.push(text);
  }
  return parts;
}

/**
 * Minimal pure-JS PDF text extractor. It reads PDF text-showing operators (Tj/TJ) directly from
 * plain streams, and from FlateDecode streams through the standard DecompressionStream API that
 * Workers implement. It deliberately has no pdfjs worker, native canvas or Node dependency.
 */
export async function extractPdfTextPure(bytes: Uint8Array): Promise<string | null> {
  // Byte-exact latin1. TextDecoder('latin1') is windows-1252 in the WHATWG spec and remaps bytes
  // 0x80-0x9F, which corrupts compressed streams, so map each byte to the same char code instead.
  const decode = (data: Uint8Array): string => {
    let out = '';
    for (let i = 0; i < data.length; i += 8192) out += String.fromCharCode(...data.subarray(i, i + 8192));
    return out;
  };
  const source = decode(bytes);
  const streams = [source];
  if (typeof DecompressionStream !== 'undefined') {
    for (const match of source.matchAll(/<<[\s\S]{0,4096}?\/FlateDecode[\s\S]{0,4096}?>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      try {
        const compressed = Uint8Array.from(match[1], (c) => c.charCodeAt(0));
        const decompressed = new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate')));
        streams.push(decode(new Uint8Array(await decompressed.arrayBuffer())));
      } catch {
        // A bad compressed stream is not text; keep checking other streams.
      }
    }
  }
  const text = cloudNormalizeWhitespace(streams.flatMap(pdfOperatorText).join('\n'));
  return text === '' ? null : text;
}

function toExtracted(parsed: ReturnType<typeof parseReceipt>['parsed']): ExtractedReceipt {
  let deadlines = { return: null as ReturnType<typeof computeDeadlines>['return'], warranty: null as ReturnType<typeof computeDeadlines>['warranty'] };
  try { deadlines = computeDeadlines(parsed.purchase_date, parsed.return_term, parsed.warranty_term); } catch { /* unsupported date range -> no deadline */ }
  return {
    merchant: parsed.merchant, purchase_date: parsed.purchase_date, currency: parsed.currency,
    minor_unit_exponent: parsed.minor_unit_exponent, line_items: parsed.line_items.map((i) => ({ ...i })),
    tax_minor: parsed.tax_minor, tip_minor: parsed.tip_minor, total_minor: parsed.total_minor,
    return_window: deadlines.return && { days: deadlines.return.days, is_estimated: deadlines.return.is_estimated },
    warranty: deadlines.warranty && { days: deadlines.warranty.days, is_estimated: deadlines.warranty.is_estimated },
    is_recurring: parsed.is_recurring, extraction_method: 'deterministic', confidence: computeConfidence(parsed),
    needs_review: parsed.review_reasons.length > 0, review_reasons: [...parsed.review_reasons],
  };
}

export async function extractCloud(bytes: Uint8Array, type: DetectedType): Promise<CloudExtract> {
  let text: string | null;
  if (type === 'text' || type === 'html') text = cloudText(bytes, type);
  else if (type === 'pdf') text = await extractPdfTextPure(bytes);
  else return { status: 'failed', reason: 'cloud_ocr_unavailable' };
  if (text === null) return { status: 'failed', reason: 'cloud_pdf_text_unavailable' };
  const parsed = parseReceipt(cloudNormalizeWhitespace(text), { documentType: type === 'html' ? 'html' : type === 'pdf' ? 'pdf' : 'text' });
  const extracted = toExtracted(parsed.parsed);
  // Keep the same validation contract as local ingestion.
  const validated = validateExtraction(extracted);
  if (validated.status !== 'ok') return { status: 'failed', reason: `validation_failed: ${validated.reasons.join('; ')}` };
  return { status: 'ok', extracted, validated, template: parsed.template, text };
}
