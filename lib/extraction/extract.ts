// Extraction orchestrator (design: Deterministic Extraction Pipeline, stages a to c).
//
//   text, html, PDF with a text layer -> deterministic parse only. No fallback. A low score
//                                        becomes needs_review at validation.
//   image, PDF without a text layer   -> OCR tier, then the vision tier if configured.
//
// A tier is followed by the next one only when confidence < CONFIDENCE_THRESHOLD or the
// balance invariant fails. A null total gives confidence 0, so it always triggers the next
// available tier. The result with the higher confidence is kept, and on a tie the earlier
// tier. A vision result is flagged needs_review (vision_unverified) unless its balance
// delta is exactly 0.
//
// The output is not validated. Callers pass `extracted` to validateExtraction().
import { CONFIDENCE_THRESHOLD } from '../config';
import { computeDeadlines, type Deadlines } from '../deadlines';
import { computeBalanceDelta, computeConfidence, isBalanced } from './confidence';
import { detectType, type DetectedType } from './detectType';
import { normalizeText, normalizeWhitespace } from './normalizeText';
import { getDefaultOcrEngine, OcrError, type OcrDocType, type OcrEngine } from './ocr';
import { parseReceipt } from './parsers';
import type { ExtractedReceipt, ParsedReceipt } from './types';
import { getVisionProvider, parseVisionOutput, type VisionProvider } from './vision';

export type ExtractionMethod = ExtractedReceipt['extraction_method'];

export interface ExtractDeps {
  /** OCR engine. Defaults to tesseract.js, which is only loaded when OCR is needed. */
  ocr?: OcrEngine;
  /** Vision provider. `undefined` reads VISION_PROVIDER, `null` turns the tier off. */
  vision?: VisionProvider | null;
  /** Defaults to CONFIDENCE_THRESHOLD from lib/config. */
  confidenceThreshold?: number;
}

export type ExtractOutcome =
  | {
      status: 'ok';
      /** Not yet validated. Pass it to validateExtraction(). */
      extracted: ExtractedReceipt;
      /** Parser output behind `extracted`: return/warranty terms (for deadlines) and provenance. */
      parsed: ParsedReceipt;
      /** The text the parser read, or null when the vision tier produced the result without any. */
      text: string | null;
      /** Name of the winning template, or null for a vision result. */
      template: string | null;
      /** Tiers that ran, in order. */
      tiers: ExtractionMethod[];
      /** Why a tier was skipped or discarded, for logs and the audit trail. */
      notes: string[];
    }
  | { status: 'rejected'; reason: 'unsupported_type' }
  /** `transient`: the same input may succeed on a retry (a worker crash). False for an unreadable document. */
  | { status: 'failed'; reason: string; stage: 'ocr'; transient: boolean };

export type ExtractOk = Extract<ExtractOutcome, { status: 'ok' }>;

interface Candidate {
  extracted: ExtractedReceipt;
  parsed: ParsedReceipt;
  text: string | null;
  template: string | null;
}

const NO_TERMS = { source: 'none' } as const;

function emptyParsed(): ParsedReceipt {
  return {
    merchant: null,
    purchase_date: null,
    currency: null,
    minor_unit_exponent: null,
    line_items: [],
    tax_minor: null,
    tip_minor: null,
    total_minor: null,
    return_term: NO_TERMS,
    warranty_term: NO_TERMS,
    is_recurring: false,
    review_reasons: [],
    provenance: [],
  };
}

/**
 * Deadlines from the purchase date and the term sources. A date that cannot be represented
 * (a deadline past year 9999, or a year before 0001) gives no deadline, never a guess.
 */
function safeDeadlines(parsed: ParsedReceipt): Deadlines {
  try {
    return computeDeadlines(parsed.purchase_date, parsed.return_term, parsed.warranty_term);
  } catch (e) {
    if (e instanceof RangeError) return { return: null, warranty: null };
    throw e;
  }
}

function toExtracted(parsed: ParsedReceipt, method: ExtractionMethod): ExtractedReceipt {
  const reasons = [...parsed.review_reasons];
  const deadlines = safeDeadlines(parsed);
  return {
    merchant: parsed.merchant,
    purchase_date: parsed.purchase_date,
    currency: parsed.currency,
    minor_unit_exponent: parsed.minor_unit_exponent,
    line_items: parsed.line_items.map((i) => ({ ...i })),
    tax_minor: parsed.tax_minor,
    tip_minor: parsed.tip_minor,
    total_minor: parsed.total_minor,
    // days = daysBetween(purchase, deadline), so addDays(purchase, days) reproduces the date.
    return_window: deadlines.return && { days: deadlines.return.days, is_estimated: deadlines.return.is_estimated },
    warranty: deadlines.warranty && { days: deadlines.warranty.days, is_estimated: deadlines.warranty.is_estimated },
    is_recurring: parsed.is_recurring,
    extraction_method: method,
    confidence: computeConfidence(parsed),
    needs_review: reasons.length > 0,
    review_reasons: reasons,
  };
}

function fromText(text: string, method: ExtractionMethod, docType: Parameters<typeof parseReceipt>[1]): Candidate {
  const { parsed, template } = parseReceipt(text, docType);
  return { extracted: toExtracted(parsed, method), parsed, text, template };
}

function needsNextTier(c: Candidate, threshold: number): boolean {
  return c.extracted.confidence < threshold || !isBalanced(c.extracted);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * The deterministic path for a document that is text already: the template registry, deadlines
 * and the confidence score. Synchronous, so the seed can run inside getDb(). extract() uses it for
 * text, HTML and PDF text layers. `text` must be normalized (normalizeTextDocument or normalizeText).
 */
export function extractText(text: string, documentType: DetectedType): ExtractOk {
  const c = fromText(text, 'deterministic', { documentType });
  return { status: 'ok', ...c, tiers: ['deterministic'], notes: [] };
}

export async function extract(bytes: Uint8Array, deps: ExtractDeps = {}): Promise<ExtractOutcome> {
  const type = detectType(bytes);
  if (type === 'unsupported_type') return { status: 'rejected', reason: 'unsupported_type' };
  const threshold = deps.confidenceThreshold ?? CONFIDENCE_THRESHOLD;
  const text = await normalizeText(bytes, type);

  // Sources with a text layer stay deterministic and never use a fallback tier.
  if (type === 'text' || type === 'html' || (type === 'pdf' && text !== null)) {
    return extractText(text ?? '', type);
  }

  // Images and PDFs without a text layer: OCR, then vision.
  const docType = type as OcrDocType;
  const tiers: ExtractionMethod[] = [];
  const notes: string[] = [];
  let ocrFailure: string | null = null;
  let ocrTransient = true;
  let best: Candidate | null = null;

  tiers.push('ocr');
  try {
    const raw = await (deps.ocr ?? getDefaultOcrEngine()).recognize({ bytes, type: docType });
    // Parsers expect normalized text, whatever engine produced it.
    best = fromText(normalizeWhitespace(raw ?? ''), 'ocr', { documentType: type });
  } catch (e) {
    ocrFailure = `ocr_failed: ${message(e)}`;
    ocrTransient = !(e instanceof OcrError) || e.transient;
    notes.push(ocrFailure);
  }

  if (best === null || needsNextTier(best, threshold)) {
    let provider: VisionProvider | null = null;
    try {
      provider = deps.vision === undefined ? getVisionProvider() : deps.vision;
    } catch (e) {
      notes.push(`vision_misconfigured: ${message(e)}`);
    }
    if (provider === null) {
      if (best !== null) notes.push('vision_skipped: no provider configured');
    } else {
      tiers.push('vision');
      const visionCandidate = await runVision(provider, bytes, docType, best, notes);
      // Keep the higher confidence. On a tie the earlier tier (OCR) stays.
      if (visionCandidate && (best === null || visionCandidate.extracted.confidence > best.extracted.confidence)) {
        best = visionCandidate;
      }
    }
  }

  if (best === null) return { status: 'failed', reason: ocrFailure ?? 'ocr_failed', stage: 'ocr', transient: ocrTransient };
  return { status: 'ok', ...best, tiers, notes };
}

async function runVision(
  provider: VisionProvider,
  bytes: Uint8Array,
  type: OcrDocType,
  ocr: Candidate | null,
  notes: string[],
): Promise<Candidate | null> {
  let raw: unknown;
  try {
    raw = await provider.extract({ bytes, type, ocrText: ocr?.text ?? null });
  } catch (e) {
    notes.push(`vision_failed: ${message(e)}`);
    return null;
  }
  const result = parseVisionOutput(raw);
  if (!result.ok) {
    notes.push(`vision_invalid: ${result.reasons.join('; ')}`);
    return null;
  }
  const r = result.receipt;
  // Vision states no terms. The OCR text is the only place a printed term can be read, and
  // only when OCR read something: an empty read says nothing about the document.
  const return_term = ocr && ocr.text !== '' ? ocr.parsed.return_term : NO_TERMS;
  const warranty_term = ocr && ocr.text !== '' ? ocr.parsed.warranty_term : NO_TERMS;
  const parsed: ParsedReceipt = {
    merchant: r.merchant,
    purchase_date: r.purchase_date,
    currency: r.currency,
    minor_unit_exponent: r.minor_unit_exponent,
    line_items: r.line_items,
    tax_minor: r.tax_minor,
    tip_minor: r.tip_minor,
    total_minor: r.total_minor,
    return_term,
    warranty_term,
    is_recurring: r.is_recurring,
    review_reasons: [],
    provenance: [],
  };
  const extracted = toExtracted(parsed, 'vision');
  // The balance is the only independent check on numbers the model produced. Only an exact
  // balance (delta 0) clears the flag. A null total has no delta, so it stays flagged too.
  if (computeBalanceDelta(extracted) !== 0) {
    extracted.review_reasons.push('vision_unverified');
    extracted.needs_review = true;
  }
  return { extracted, parsed, text: ocr?.text ?? null, template: null };
}
