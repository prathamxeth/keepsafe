/**
 * Stage (b) inputs: turn a detected document into plain text for the parsers.
 * Pure and deterministic: the same bytes always give the same string.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { DetectedType } from './detectType';

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
};

function decodeCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return '\uFFFD';
  }
  return String.fromCodePoint(cp);
}

function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (m, dec, hex, name) => {
    if (dec !== undefined) return decodeCodePoint(parseInt(dec, 10));
    if (hex !== undefined) return decodeCodePoint(parseInt(hex, 16));
    const named = NAMED_ENTITIES[name as string];
    return named !== undefined ? named : m;
  });
}

/**
 * Fixed HTML tag-stripping routine. Line breaks are kept for
 * <br>, <tr>, <p>, and <li> (opening and closing tags). Table cells are
 * separated by a space so "Total</td><td>$5" stays on one line.
 */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:br|tr|p|li)\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  // Opening and closing block tags each emit a newline, so blank lines carry
  // no meaning in HTML output and are removed.
  return normalizeWhitespace(decodeEntities(stripped)).replace(/\n{2,}/g, '\n');
}

/**
 * Canonical whitespace form: NFC, LF line endings, horizontal whitespace runs
 * collapsed to one space, lines trimmed, at most one consecutive blank line,
 * no leading or trailing blank lines.
 */
export function normalizeWhitespace(text: string): string {
  const lines = text
    .normalize('NFC')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?|\f|\v|\u2028|\u2029/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim());

  const out: string[] = [];
  for (const line of lines) {
    if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

/** Pages beyond this are ignored, which bounds work on hostile PDFs. */
const MAX_PDF_PAGES = 50;
/** Text items whose baselines differ by more than this (PDF units) start a new line. */
const LINE_TOLERANCE = 2;

/**
 * Extracts the embedded text layer of a PDF with pdfjs-dist (no OCR).
 * Returns `null` when the PDF is unreadable or has no text layer.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<string | null> {
  let doc: PDFDocumentProxy | undefined;
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // pdfjs transfers the buffer to its worker, so hand it a copy.
    doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;

    const pages: string[] = [];
    const pageCount = Math.min(doc.numPages, MAX_PDF_PAGES);
    for (let n = 1; n <= pageCount; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = '';
      let lastY: number | null = null;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const y = item.transform[5] as number;
        if (lastY !== null && Math.abs(y - lastY) > LINE_TOLERANCE && !text.endsWith('\n')) {
          text += '\n';
        }
        text += item.str;
        if (item.hasEOL) text += '\n';
        lastY = y;
      }
      pages.push(text);
    }
    const normalized = normalizeWhitespace(pages.join('\n'));
    return normalized === '' ? null : normalized;
  } catch {
    return null;
  } finally {
    await doc?.destroy().catch(() => undefined);
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Normalized text of a document that is text already (plain text or HTML). Synchronous, so the
 * seed can run inside getDb(). normalizeText() uses it for both types.
 */
export function normalizeTextDocument(bytes: Uint8Array, type: 'text' | 'html'): string {
  const decoded = decodeUtf8(bytes);
  return type === 'html' ? htmlToText(decoded) : normalizeWhitespace(decoded);
}

/**
 * Returns the normalized text of a document, or `null` when the document has
 * no usable text (images, unsupported types, and PDFs without a text layer).
 * A `null` result means the caller may try OCR (task 3.6).
 */
export async function normalizeText(
  bytes: Uint8Array,
  type: DetectedType,
): Promise<string | null> {
  switch (type) {
    case 'text':
    case 'html':
      return normalizeTextDocument(bytes, type);
    case 'pdf':
      return extractPdfText(bytes);
    default:
      return null;
  }
}
