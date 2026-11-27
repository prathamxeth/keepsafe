// Task 3.16: extra document-shape examples and an opt-in real OCR smoke test.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extract } from '@/lib/extraction/extract';
import { createTesseractEngine } from '@/lib/extraction/ocr';
import { buildPdf } from '../../helpers/pdf';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function expectOk<T extends { status: string }>(outcome: T): Extract<T, { status: 'ok' }> {
  if (outcome.status !== 'ok') throw new Error(`expected successful extraction, got ${JSON.stringify(outcome)}`);
  return outcome as Extract<T, { status: 'ok' }>;
}

describe('additional parser document examples', () => {
  it('parses an HTML receipt after stripping tags and decoding entities', async () => {
    const html = [
      '<html><body>',
      '<p>Merchant: Café Lumière</p>',
      '<p>Purchase date: 2024-10-15</p>',
      '<table><tr><td>Tea</td><td>&euro;2,50</td></tr></table>',
      '<p>Total &euro;2,50</p>',
      '</body></html>',
    ].join('');

    const outcome = expectOk(await extract(encode(html), { vision: null }));
    expect(outcome.tiers).toEqual(['deterministic']);
    expect(outcome.extracted).toMatchObject({
      extraction_method: 'deterministic',
      merchant: 'Café Lumière',
      purchase_date: '2024-10-15',
      currency: 'EUR',
      total_minor: 250,
    });
    expect(outcome.parsed.line_items).toEqual([{ description: 'Tea', quantity: 1, amount_minor: 250 }]);
  });

  it('parses a plain-text email body as text without invoking OCR', async () => {
    const emailBody = [
      'Merchant: Mailbox Music',
      'Invoice date: 2024-11-01',
      'Monthly Plan $9.99',
      'Subtotal $9.99',
      'Total $9.99',
      'Subscription renewal: automatic',
    ].join('\n');

    const outcome = expectOk(await extract(encode(emailBody), { vision: null }));
    expect(outcome.tiers).toEqual(['deterministic']);
    expect(outcome.template).toBe('subscriptionInvoice');
    expect(outcome.extracted).toMatchObject({
      extraction_method: 'deterministic',
      merchant: 'Mailbox Music',
      purchase_date: '2024-11-01',
      total_minor: 999,
      is_recurring: true,
    });
    expect(outcome.parsed.return_term).toEqual({ source: 'none' });
    expect(outcome.parsed.warranty_term).toEqual({ source: 'none' });
  });

  it('parses a PDF embedded text layer and does not enter OCR', async () => {
    const pdf = buildPdf([
      'Merchant: Layer Books',
      'Purchase date: 2024-12-20',
      'Notebook $4.50',
      'Tax $0.50',
      'Total $5.00',
    ]);

    const outcome = expectOk(await extract(pdf, { vision: null }));
    expect(outcome.tiers).toEqual(['deterministic']);
    expect(outcome.text).toContain('Merchant: Layer Books');
    expect(outcome.text).toContain('Total $5.00');
    expect(outcome.extracted).toMatchObject({
      extraction_method: 'deterministic',
      merchant: 'Layer Books',
      purchase_date: '2024-12-20',
      currency: 'USD',
      total_minor: 500,
    });
    expect(outcome.parsed.line_items).toEqual([{ description: 'Notebook', quantity: 1, amount_minor: 450 }]);
  });
});

describe('real OCR example', () => {
  it.skipIf(process.env.RUN_OCR !== '1')('recognizes the PNG receipt fixture with tesseract.js', async () => {
    const fixture = readFileSync(path.join(process.cwd(), 'test/fixtures/receipts/ocr-example.png'));
    const cache = mkdtempSync(path.join(tmpdir(), 'papertrail-ocr-'));
    const engine = createTesseractEngine({ cachePath: cache });
    try {
      const text = await engine.recognize({ bytes: fixture, type: 'png' });
      expect(text?.toLowerCase()).toContain('total');
      expect(text).toMatch(/5[.,]00/);
    } finally {
      await engine.close?.();
      rmSync(cache, { recursive: true, force: true });
    }
  }, 120_000);
});
