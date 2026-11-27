// Task 3.6 tests: the extraction orchestrator with stub OCR and vision tiers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extract, type ExtractOutcome } from '@/lib/extraction/extract';
import { OcrError, type OcrEngine, type OcrInput } from '@/lib/extraction/ocr';
import { normalizeWhitespace } from '@/lib/extraction/normalizeText';
import { validateExtraction } from '@/lib/extraction/validate';
import { clearVisionProviders, registerVisionProvider, type VisionInput, type VisionProvider } from '@/lib/extraction/vision';
import { fixtureBytes, type FixtureName } from '../../helpers/fixtures';
import { buildPdf } from '../../helpers/pdf';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const fixtureText = (n: FixtureName): string => fixtureBytes(n).toString('utf8');
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function stubOcr(result: string | null | Error) {
  const calls: OcrInput[] = [];
  const engine: OcrEngine = {
    async recognize(input) {
      calls.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { engine, calls };
}

function stubVision(result: unknown | Error) {
  const calls: VisionInput[] = [];
  const provider: VisionProvider = {
    name: 'stub',
    async extract(input) {
      calls.push(input);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { provider, calls };
}

/** A vision payload in the ExtractedReceipt shape. */
function visionReceipt(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    merchant: 'Vision Shop',
    purchase_date: '2024-02-02',
    currency: 'USD',
    minor_unit_exponent: 2,
    line_items: [{ description: 'Widget', quantity: 1, amount_minor: 1000 }],
    tax_minor: null,
    tip_minor: null,
    total_minor: 1000,
    return_window: null,
    warranty: null,
    is_recurring: false,
    extraction_method: 'vision',
    confidence: 100,
    needs_review: false,
    review_reasons: [],
    ...over,
  };
}

function ok(o: ExtractOutcome): Extract<ExtractOutcome, { status: 'ok' }> {
  if (o.status !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(o)}`);
  return o;
}

afterEach(() => {
  clearVisionProviders();
  vi.unstubAllEnvs();
});

describe('sources without a fallback', () => {
  it('parses a text document deterministically and never calls OCR', async () => {
    const { engine, calls } = stubOcr('should not be used');
    const o = ok(await extract(fixtureBytes('electronics-warranty'), { ocr: engine, vision: null }));
    expect(calls).toHaveLength(0);
    expect(o.tiers).toEqual(['deterministic']);
    expect(o.extracted).toMatchObject({
      extraction_method: 'deterministic',
      merchant: 'BestBuy',
      total_minor: 34999,
      confidence: 100,
      needs_review: false,
    });
    expect(o.template).toBe('genericPos');
    expect(o.parsed.warranty_term).toEqual({ source: 'printed', term: { value: 1, unit: 'years' } });
  });

  it('keeps a low-score text document deterministic and lets validation flag it', async () => {
    const vision = stubVision(visionReceipt());
    const { engine, calls } = stubOcr('x');
    const o = ok(await extract(fixtureBytes('edge-unreadable-total'), { ocr: engine, vision: vision.provider }));
    expect(calls).toHaveLength(0);
    expect(vision.calls).toHaveLength(0);
    expect(o.extracted.extraction_method).toBe('deterministic');
    expect(o.extracted.total_minor).toBeNull();
    const v = validateExtraction(o.extracted);
    expect(v.status === 'ok' && v.receipt).toMatchObject({
      needs_review: true,
      confidence: 0,
      review_reasons: expect.arrayContaining(['total_unreadable']),
    });
  });

  it('parses HTML without OCR', async () => {
    const html = '<html><body><p>Corner Shop</p><p>Date: 2024-01-05</p><p>Tea  $2.00</p><p>Total  $2.00</p></body></html>';
    const { engine, calls } = stubOcr('x');
    const o = ok(await extract(enc(html), { ocr: engine, vision: null }));
    expect(calls).toHaveLength(0);
    expect(o.extracted).toMatchObject({ extraction_method: 'deterministic', merchant: 'Corner Shop', total_minor: 200 });
  });

  it('uses the text layer of a PDF and skips OCR and vision', async () => {
    const pdf = buildPdf(['Corner Shop', 'Date: 2024-01-05', 'Tea $2.00', 'Total $2.00']);
    const { engine, calls } = stubOcr('x');
    const vision = stubVision(visionReceipt());
    const o = ok(await extract(pdf, { ocr: engine, vision: vision.provider }));
    expect(calls).toHaveLength(0);
    expect(vision.calls).toHaveLength(0);
    expect(o.tiers).toEqual(['deterministic']);
    expect(o.extracted).toMatchObject({ extraction_method: 'deterministic', merchant: 'Corner Shop', total_minor: 200 });
  });

  it('rejects an unsupported type', async () => {
    expect(await extract(Uint8Array.from([0xff, 0xfe, 0x00, 0x01]))).toEqual({
      status: 'rejected',
      reason: 'unsupported_type',
    });
  });
});

describe('OCR tier', () => {
  it('reads an image through OCR and the same parsers', async () => {
    const { engine, calls } = stubOcr(fixtureText('electronics-warranty'));
    const vision = stubVision(visionReceipt());
    const o = ok(await extract(PNG, { ocr: engine, vision: vision.provider }));
    expect(calls).toEqual([{ bytes: PNG, type: 'png' }]);
    expect(vision.calls).toHaveLength(0); // OCR scored 100 and balanced
    expect(o.tiers).toEqual(['ocr']);
    expect(o.extracted).toMatchObject({ extraction_method: 'ocr', merchant: 'BestBuy', total_minor: 34999, confidence: 100 });
    expect(o.text).toBe(normalizeWhitespace(fixtureText('electronics-warranty')));
  });

  it('sends a PDF with no text layer to OCR as a pdf', async () => {
    const { engine, calls } = stubOcr(fixtureText('edge-jpy'));
    const o = ok(await extract(buildPdf([]), { ocr: engine, vision: null }));
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe('pdf');
    expect(o.extracted).toMatchObject({ extraction_method: 'ocr', currency: 'JPY', total_minor: 1848 });
  });

  it('with nothing readable and no vision, returns an empty flagged receipt and invents nothing', async () => {
    const o = ok(await extract(PNG, { ocr: stubOcr(null).engine, vision: null }));
    expect(o.extracted).toMatchObject({ merchant: null, purchase_date: null, total_minor: null, confidence: 0 });
    expect(o.extracted.line_items).toEqual([]);
    expect(o.notes).toContain('vision_skipped: no provider configured');
    const v = validateExtraction(o.extracted);
    expect(v.status === 'ok' && v.receipt.review_reasons).toEqual(
      expect.arrayContaining(['missing_merchant', 'missing_purchase_date', 'total_unreadable', 'missing_currency']),
    );
  });

  it('fails with stage ocr when OCR throws and there is no other tier', async () => {
    const o = await extract(PNG, { ocr: stubOcr(new Error('worker crashed')).engine, vision: null });
    expect(o).toEqual({ status: 'failed', reason: 'ocr_failed: worker crashed', stage: 'ocr', transient: true });
  });
});

describe('OCR failure kinds', () => {
  it('marks an unreadable document as not transient', async () => {
    const o = await extract(PNG, { ocr: stubOcr(new OcrError('cannot rasterize PDF: bad', { transient: false })).engine, vision: null });
    expect(o).toMatchObject({ status: 'failed', stage: 'ocr', transient: false });
  });

  it('marks a plain engine error as transient', async () => {
    const o = await extract(PNG, { ocr: stubOcr(new OcrError('OCR failed: crash')).engine, vision: null });
    expect(o).toMatchObject({ status: 'failed', transient: true });
  });
});

describe('vision tier', () => {
  const lowOcr = (): string => fixtureText('edge-unreadable-total'); // confidence 0

  it('runs after a failing OCR result and wins on higher confidence', async () => {
    const vision = stubVision(visionReceipt());
    const o = ok(await extract(PNG, { ocr: stubOcr(lowOcr()).engine, vision: vision.provider }));
    expect(o.tiers).toEqual(['ocr', 'vision']);
    expect(vision.calls).toHaveLength(1);
    expect(vision.calls[0]).toMatchObject({ type: 'png', ocrText: expect.stringContaining('Corner Cafe') });
    expect(o.extracted).toMatchObject({ extraction_method: 'vision', merchant: 'Vision Shop', total_minor: 1000, confidence: 100 });
    expect(o.template).toBeNull();
  });

  it('does not flag a vision result whose balance is exactly 0', async () => {
    const o = ok(await extract(PNG, { ocr: stubOcr(lowOcr()).engine, vision: stubVision(visionReceipt()).provider }));
    expect(o.extracted.needs_review).toBe(false);
    expect(o.extracted.review_reasons).toEqual([]);
  });

  it('flags a vision result with delta 1 as vision_unverified', async () => {
    const vision = stubVision(visionReceipt({ total_minor: 1001 }));
    const o = ok(await extract(PNG, { ocr: stubOcr(lowOcr()).engine, vision: vision.provider }));
    expect(o.extracted.extraction_method).toBe('vision');
    expect(o.extracted.needs_review).toBe(true);
    expect(o.extracted.review_reasons).toContain('vision_unverified');
  });

  it('ignores the confidence, review flag and deadlines the provider claims', async () => {
    const vision = stubVision(
      visionReceipt({
        total_minor: 1001,
        confidence: 100,
        needs_review: false,
        return_window: { days: 30, is_estimated: false },
        warranty: { days: 365, is_estimated: false },
      }),
    );
    const o = ok(await extract(PNG, { ocr: stubOcr(lowOcr()).engine, vision: vision.provider }));
    expect(o.extracted.needs_review).toBe(true);
    // The provider claimed printed (is_estimated: false) terms. They are ignored. The deadlines
    // come from the term wording in the OCR text (nothing printed, so the defaults) and the
    // vision purchase date, and are flagged as estimates.
    expect(o.extracted.return_window).toEqual({ days: 30, is_estimated: true });
    expect(o.extracted.warranty).toEqual({ days: 365, is_estimated: true });
  });

  it('gives no deadlines when OCR read nothing, because nothing says the document is a retail receipt', async () => {
    const o = ok(await extract(PNG, { ocr: stubOcr(null).engine, vision: stubVision(visionReceipt()).provider }));
    expect(o.extracted.extraction_method).toBe('vision');
    expect(o.extracted.return_window).toBeNull();
    expect(o.extracted.warranty).toBeNull();
  });

  it('keeps the OCR result on a confidence tie', async () => {
    // OCR reads the imbalance-of-2 receipt: confidence 80, delta 2. Vision returns the same numbers.
    const vision = stubVision(
      visionReceipt({
        merchant: 'Ace Hardware',
        line_items: [
          { description: 'Claw Hammer', quantity: 1, amount_minor: 1200 },
          { description: 'Box of Nails', quantity: 1, amount_minor: 800 },
        ],
        tax_minor: 100,
        total_minor: 2102,
      }),
    );
    const o = ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-imbalance-2')).engine, vision: vision.provider }));
    expect(vision.calls).toHaveLength(1);
    expect(o.tiers).toEqual(['ocr', 'vision']);
    expect(o.extracted.extraction_method).toBe('ocr');
    expect(o.extracted.confidence).toBe(80);
  });

  it('keeps the OCR result when vision scores lower', async () => {
    const vision = stubVision(visionReceipt({ merchant: null, purchase_date: null, total_minor: 1001, line_items: [] }));
    const o = ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-imbalance-2')).engine, vision: vision.provider }));
    expect(o.extracted.extraction_method).toBe('ocr');
  });

  it('prefers vision when it balances and OCR does not', async () => {
    const vision = stubVision(visionReceipt({ merchant: 'Ace Hardware', total_minor: 1000 }));
    const o = ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-imbalance-2')).engine, vision: vision.provider }));
    expect(o.extracted).toMatchObject({ extraction_method: 'vision', confidence: 100, needs_review: false });
  });

  it('is not called when OCR is good enough', async () => {
    const vision = stubVision(visionReceipt());
    ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-dec31')).engine, vision: vision.provider }));
    expect(vision.calls).toHaveLength(0);
  });

  it('uses the confidence threshold passed in', async () => {
    // edge-no-merchant scores 80 and balances: no fallback at 80, fallback at 90.
    const text = fixtureText('edge-no-merchant');
    const a = stubVision(visionReceipt());
    ok(await extract(PNG, { ocr: stubOcr(text).engine, vision: a.provider, confidenceThreshold: 80 }));
    expect(a.calls).toHaveLength(0);
    const b = stubVision(visionReceipt());
    const o = ok(await extract(PNG, { ocr: stubOcr(text).engine, vision: b.provider, confidenceThreshold: 90 }));
    expect(b.calls).toHaveLength(1);
    expect(o.extracted.extraction_method).toBe('vision');
  });

  it('discards invalid provider output and keeps OCR', async () => {
    const vision = stubVision(visionReceipt({ total_minor: 10.5 }));
    const o = ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-imbalance-2')).engine, vision: vision.provider }));
    expect(o.extracted.extraction_method).toBe('ocr');
    expect(o.notes.some((n) => n.startsWith('vision_invalid:'))).toBe(true);
  });

  it('discards a provider failure and keeps OCR', async () => {
    const vision = stubVision(new Error('timeout'));
    const o = ok(await extract(PNG, { ocr: stubOcr(fixtureText('edge-imbalance-2')).engine, vision: vision.provider }));
    expect(o.extracted.extraction_method).toBe('ocr');
    expect(o.notes).toContain('vision_failed: timeout');
  });

  it('can rescue an OCR crash, and a null total stays flagged total_unreadable', async () => {
    const vision = stubVision(visionReceipt({ total_minor: null }));
    const o = ok(await extract(PNG, { ocr: stubOcr(new Error('worker crashed')).engine, vision: vision.provider }));
    expect(o.extracted).toMatchObject({ extraction_method: 'vision', total_minor: null, confidence: 0, needs_review: true });
    expect(o.extracted.review_reasons).toContain('vision_unverified');
    const v = validateExtraction(o.extracted);
    expect(v.status === 'ok' && v.receipt).toMatchObject({
      needs_review: true,
      confidence: 0,
      review_reasons: expect.arrayContaining(['total_unreadable']),
    });
    expect(v.status === 'ok' && v.balance_delta_minor).toBe(0);
  });

  it('takes return and warranty terms from the OCR text, not from vision', async () => {
    // The OCR text has a printed 30-day return term and a total that does not balance.
    const text = fixtureText('edge-dec31').replace('$25.92', '$25.95');
    const o = ok(await extract(PNG, { ocr: stubOcr(text).engine, vision: stubVision(visionReceipt()).provider }));
    expect(o.extracted.extraction_method).toBe('vision');
    expect(o.parsed.return_term).toEqual({ source: 'printed', term: { value: 30, unit: 'days' } });
  });
});

describe('vision provider from the environment', () => {
  const lowOcr = (): OcrEngine => stubOcr(fixtureText('edge-unreadable-total')).engine;

  it('is skipped when VISION_PROVIDER is not set', async () => {
    vi.stubEnv('VISION_PROVIDER', '');
    const o = ok(await extract(PNG, { ocr: lowOcr() }));
    expect(o.tiers).toEqual(['ocr']);
    expect(o.notes).toContain('vision_skipped: no provider configured');
  });

  it('uses a registered provider named by VISION_PROVIDER', async () => {
    const vision = stubVision(visionReceipt());
    registerVisionProvider('stub', () => vision.provider);
    vi.stubEnv('VISION_PROVIDER', 'stub');
    const o = ok(await extract(PNG, { ocr: lowOcr() }));
    expect(o.tiers).toEqual(['ocr', 'vision']);
    expect(o.extracted.extraction_method).toBe('vision');
  });

  it('notes a misconfigured provider and keeps the OCR result', async () => {
    vi.stubEnv('VISION_PROVIDER', 'typo');
    const o = ok(await extract(PNG, { ocr: lowOcr() }));
    expect(o.extracted.extraction_method).toBe('ocr');
    expect(o.notes.some((n) => n.startsWith('vision_misconfigured:'))).toBe(true);
  });
});

describe('determinism', () => {
  it('gives the same result for the same bytes and the same tier outputs', async () => {
    const run = () => extract(PNG, { ocr: stubOcr(fixtureText('edge-european-comma')).engine, vision: null });
    expect(await run()).toEqual(await run());
  });
});
