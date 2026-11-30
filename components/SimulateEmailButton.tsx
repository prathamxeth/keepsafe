'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from 'open-glass-ui';
import { LoaderCircle, MailPlus } from 'lucide-react';
import { apiFetch } from '@/lib/client/apiFetch';
import { ingestReasonLabel } from './labels';
import { buildSimulatedEmail } from './simulateEmailPayload';

interface Outcome {
  tone: 'ok' | 'info' | 'error';
  text: string;
  receiptId?: number;
}

const TONE = { ok: 'text-[#0A6B47]', info: 'text-[#334A66]', error: 'text-[#C42B45]' } as const;

/** Posts a canned receipt email to /api/ingest/email. Each click is a new order, so a new receipt. */
export function SimulateEmailButton() {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function simulate(): Promise<void> {
    setBusy(true);
    setOutcome(null);
    const payload = buildSimulatedEmail();
    try {
      const res = await apiFetch('/api/ingest/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { results?: { status?: string; receiptId?: number | null; reasons?: string[] }[] } | null;
      const first = body?.results?.[0];
      if (first?.status === 'created' || first?.status === 'needs_review') {
        setOutcome({ tone: 'ok', text: `Email from ${payload.from} added.`, receiptId: first.receiptId ?? undefined });
        // LiveRefresh watches the vault version and refreshes the receipt list for us.
      } else if (first?.status === 'duplicate') {
        setOutcome({ tone: 'info', text: 'That email is already in your vault.', receiptId: first.receiptId ?? undefined });
      } else {
        const reason = first?.reasons?.[0];
        setOutcome({ tone: 'error', text: reason ? `Not added: ${ingestReasonLabel(reason)}.` : 'The email could not be processed.' });
      }
    } catch {
      setOutcome({ tone: 'error', text: 'Could not reach the vault. Is KeepSafe still running?' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" onClick={() => void simulate()} disabled={busy} variant="quiet" className="!w-full">
        {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <MailPlus aria-hidden="true" className="h-4 w-4" />}
        Simulate email receipt
      </Button>
      <p aria-live="polite" className={`text-xs ${outcome === null ? 'sr-only' : TONE[outcome.tone]}`}>
        {outcome?.text}{' '}
        {outcome?.receiptId !== undefined && (
          <Link href={`/?receipt=${outcome.receiptId}`} scroll={false} className="font-medium text-[#2F639D] underline underline-offset-4 hover:text-[#255387]">
            View receipt #{outcome.receiptId}
          </Link>
        )}
      </p>
    </div>
  );
}
