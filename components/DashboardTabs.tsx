'use client';

import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { IdCard, ReceiptText } from 'lucide-react';

type Tab = 'receipts' | 'vault';

/**
 * Receipts and Personal Vault as two tabs. Both panels stay mounted, so the receipt list (rendered
 * on the server) and the vault form keep their state when switching. Arrow keys move between tabs.
 */
export function DashboardTabs({ receipts, vault }: { receipts: ReactNode; vault: ReactNode }) {
  const [tab, setTab] = useState<Tab>('receipts');
  const refs = useRef<Record<Tab, HTMLButtonElement | null>>({ receipts: null, vault: null });
  const order: Tab[] = ['receipts', 'vault'];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const i = order.indexOf(tab);
    const next = event.key === 'ArrowRight' ? order[(i + 1) % order.length] : event.key === 'ArrowLeft' ? order[(i + order.length - 1) % order.length] : null;
    if (next === null) return;
    event.preventDefault();
    setTab(next);
    refs.current[next]?.focus();
  }

  const tabClass = (active: boolean): string =>
    `inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
      active ? 'bg-white/85 text-[#0F1E33] shadow-card' : 'text-[#334A66] hover:bg-white/55'
    }`;

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label="Vault sections" onKeyDown={onKeyDown} className="panel inline-flex gap-1 !rounded-2xl p-1">
        <button ref={(el) => void (refs.current.receipts = el)} role="tab" id="tab-receipts" aria-selected={tab === 'receipts'} aria-controls="panel-receipts" tabIndex={tab === 'receipts' ? 0 : -1} onClick={() => setTab('receipts')} className={tabClass(tab === 'receipts')}>
          <ReceiptText aria-hidden="true" className="h-4 w-4" />
          Receipts
        </button>
        <button ref={(el) => void (refs.current.vault = el)} role="tab" id="tab-vault" aria-selected={tab === 'vault'} aria-controls="panel-vault" tabIndex={tab === 'vault' ? 0 : -1} onClick={() => setTab('vault')} className={tabClass(tab === 'vault')}>
          <IdCard aria-hidden="true" className="h-4 w-4" />
          Personal Vault
        </button>
      </div>
      <div role="tabpanel" id="panel-receipts" aria-labelledby="tab-receipts" hidden={tab !== 'receipts'}>
        {receipts}
      </div>
      <div role="tabpanel" id="panel-vault" aria-labelledby="tab-vault" hidden={tab !== 'vault'}>
        {vault}
      </div>
    </div>
  );
}
