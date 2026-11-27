// Task 6.9: the simulated email payload. Two clicks are two receipts; one payload sent twice is one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildSimulatedEmail } from '@/components/simulateEmailPayload';
import { badgeTone, daysLeft } from '@/components/badgeState';
import { EmailSchema } from '@/lib/api/email';
import { addDays } from '@/lib/deadlines';
import { extract } from '@/lib/extraction/extract';
import { ingestFile } from '@/lib/ingest/ingestFile';
import { freshDb } from '../../helpers/db';

/**
 * A fresh copy of the builder, so its "times only move forward" guard starts empty. Without it,
 * the calls above made with the real clock would push a pinned 2026-11-24 time forward to today's
 * date, and these tests would only pass until that day ended.
 */
async function freshBuilder(): Promise<typeof buildSimulatedEmail> {
  vi.resetModules();
  return (await import('@/components/simulateEmailPayload')).buildSimulatedEmail;
}

describe('buildSimulatedEmail', () => {
  it('gives a different body and receivedAt on every call', () => {
    const a = buildSimulatedEmail();
    const b = buildSimulatedEmail();
    expect(b.body).not.toBe(a.body);
    expect(b.receivedAt).not.toBe(a.receivedAt);
    expect(b.subject).not.toBe(a.subject);
  });

  it('stays unique and moves forward even for calls in the same millisecond', () => {
    const now = Date.parse('2026-11-24T09:00:00.000Z');
    const a = buildSimulatedEmail(now);
    const b = buildSimulatedEmail(now);
    expect(b.body).not.toBe(a.body);
    expect(Date.parse(b.receivedAt)).toBeGreaterThan(Date.parse(a.receivedAt));
  });

  it('passes the email route schema exactly, with no extra keys', () => {
    const payload = buildSimulatedEmail();
    const parsed = EmailSchema.safeParse(payload);
    expect(parsed.success).toBe(true);
    expect(Object.keys(payload).sort()).toEqual(['body', 'bodyFormat', 'from', 'receivedAt', 'subject']);
  });

  it('is a complete receipt: dated the day it is sent, balanced, with a 14-day return and a 1-year warranty', async () => {
    const payload = (await freshBuilder())(Date.parse('2026-11-24T23:59:00.000Z'));
    const outcome = await extract(Buffer.from(payload.body, 'utf8'), { vision: null });
    if (outcome.status !== 'ok') throw new Error('expected ok');
    expect(outcome.template).toBe('genericPos');
    expect(outcome.parsed).toMatchObject({
      merchant: 'Northwind Electronics',
      purchase_date: '2026-11-24',
      currency: 'USD',
      total_minor: 16234,
      tax_minor: 1237,
      return_term: { source: 'printed', term: { value: 14, unit: 'days' } },
      warranty_term: { source: 'printed', term: { value: 1, unit: 'years' } },
    });
    expect(outcome.extracted).toMatchObject({ confidence: 100, needs_review: false });
  });

  it('stored on the day it is sent, it shows one amber countdown and one emerald one', async () => {
    const db = freshDb();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-sim-'));
    try {
      const payload = (await freshBuilder())(Date.parse('2026-11-24T12:00:00.000Z'));
      const r = await ingestFile({
        bytes: Buffer.from(payload.body, 'utf8'),
        filename: 'email.txt',
        source: 'email',
        sourceMeta: { email: { from: payload.from, subject: payload.subject, receivedAt: payload.receivedAt } },
        db,
        deps: { vaultDir: path.join(root, 'vault'), inboxDir: path.join(root, 'inbox') },
      });
      expect(r.status).toBe('created');
      const row = db.prepare('SELECT return_deadline, warranty_expires_on FROM receipts WHERE id = ?').get(r.receiptId) as {
        return_deadline: string;
        warranty_expires_on: string;
      };
      expect(row.return_deadline).toBe(addDays('2026-11-24', 14));
      expect(badgeTone(daysLeft('2026-11-24', row.return_deadline))).toBe('amber');
      expect(badgeTone(daysLeft('2026-11-24', row.warranty_expires_on))).toBe('emerald');
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
