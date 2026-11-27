// Vision tier: an optional provider that reads the document image itself. No provider is
// bundled. The tier runs only when VISION_PROVIDER names a provider that the host app has
// registered, and only after OCR has failed the fallback rule (see extract.ts).
// Provider output is untrusted: it is checked against the strict extraction schema, and
// the confidence, review flags, and deadlines in it are never used.
import { ExtractedReceiptSchema } from './schema';
import { exponentFor } from './money';
import type { OcrDocType } from './ocr';
import type { ExtractedReceipt } from './types';

export interface VisionInput {
  bytes: Uint8Array;
  type: OcrDocType;
  /** What OCR read, when it read anything. A hint only. */
  ocrText: string | null;
}

export interface VisionProvider {
  readonly name: string;
  /** Returns JSON in the ExtractedReceipt shape, with null for any field that is not readable. */
  extract(input: VisionInput): Promise<unknown>;
}

const registry = new Map<string, () => VisionProvider>();

export function registerVisionProvider(name: string, factory: () => VisionProvider): void {
  registry.set(name, factory);
}

/** Test helper: forget every registered provider. */
export function clearVisionProviders(): void {
  registry.clear();
}

/**
 * The configured provider, or null when VISION_PROVIDER is unset or empty (the tier is
 * skipped). A name that no registered provider has is a configuration error and throws,
 * so a typo is never mistaken for "no provider".
 */
export function getVisionProvider(env: Record<string, string | undefined> = process.env): VisionProvider | null {
  const name = env.VISION_PROVIDER;
  if (name === undefined || name === '') return null;
  const factory = registry.get(name);
  if (!factory) {
    throw new Error(
      `Invalid VISION_PROVIDER: ${JSON.stringify(name)}. Registered providers: ${
        Array.from(registry.keys()).join(', ') || 'none'
      }.`,
    );
  }
  return factory();
}

export type VisionParseResult =
  | { ok: true; receipt: ExtractedReceipt }
  | { ok: false; reasons: string[] };

/**
 * Validates provider output. The strict schema rejects unknown keys, floats, impossible
 * dates, and non-ISO currencies. The exponent must match the static ISO 4217 table.
 * Metadata and deadlines are overwritten: the provider cannot set its own confidence,
 * skip review, or state a return window or warranty.
 */
export function parseVisionOutput(raw: unknown): VisionParseResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reasons: ['not a JSON object'] };
  }
  const parsed = ExtractedReceiptSchema.safeParse({
    ...(raw as Record<string, unknown>),
    return_window: null,
    warranty: null,
    extraction_method: 'vision',
    confidence: 0,
    needs_review: false,
    review_reasons: [],
  });
  if (!parsed.success) {
    return {
      ok: false,
      reasons: parsed.error.issues.slice(0, 5).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`),
    };
  }
  const r = parsed.data;
  if (r.currency !== null && exponentFor(r.currency) !== r.minor_unit_exponent) {
    return { ok: false, reasons: [`minor_unit_exponent does not match the ISO 4217 exponent for ${r.currency}`] };
  }
  return { ok: true, receipt: r };
}
