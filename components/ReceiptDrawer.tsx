import Link from 'next/link';
import { Button, Sheet } from 'open-glass-ui';
import { ExternalLink, X } from 'lucide-react';
import type { ReceiptDetail } from '@/lib/db/queries';
import { CloseOnEscape } from './CloseOnEscape';
import { DrawerPanel } from './DrawerPanel';
import { ReceiptDetailView } from './ReceiptDetail';

export interface ReceiptDrawerProps {
  receiptId: number;
  /** Null when the id is not in the vault. */
  receipt: ReceiptDetail | null;
  today: string;
  /** Where closing leads, the dashboard without the drawer. */
  closeHref: string;
}

const TITLE_ID = 'receipt-drawer-title';

/**
 * Server component: the receipt detail as a liquid-glass sheet over the dashboard. It is driven by
 * the `?receipt=<id>` search param, so it is a plain link, survives live refresh, and can be
 * shared. The browser address bar shows papertrail://vault/receipts/<id> while it is open.
 */
export function ReceiptDrawer({ receiptId, receipt, today, closeHref }: ReceiptDrawerProps) {
  return (
    <>
      <Link
        href={closeHref}
        scroll={false}
        tabIndex={-1}
        aria-label="Close receipt details"
        className="fixed inset-0 z-30 bg-[#0F1E33]/25 backdrop-blur-[2px]"
      />
      {/* A modal sheet: role and aria-modal tell assistive tech the page behind is unavailable, and
          the dashboard marks that content inert while the drawer is open (app/page.tsx). 0.95 white
          keeps muted text at WCAG AA (4.8:1) over the dimmed sky. */}
      <Sheet
        open
        side="right"
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        className="!z-40 flex flex-col !border-l !border-[#9BA4B2]/70 !bg-white/95"
      >
        <DrawerPanel>
          <CloseOnEscape href={closeHref} />
          <div className="flex items-center justify-between gap-3 border-b border-[#A7A7A7] bg-gradient-to-b from-[#F4F4F4] to-[#E7E7E7] px-5 py-3">
            <p className="font-mono text-xs uppercase tracking-wider text-[#5B6E87]">papertrail://vault/receipts/{receiptId}</p>
            <div className="flex items-center gap-2">
              {receipt !== null && (
                <Button as={Link} href={`/receipts/${receiptId}`} variant="quiet" className="!px-2.5 !py-1.5 !text-xs">
                  Full page
                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              )}
              <Button
                as={Link}
                href={closeHref}
                scroll={false}
                autoFocus
                variant="ghost"
                aria-label="Close receipt details"
                className="!h-8 !w-8 !p-0 !text-[#334A66] hover:!bg-white/70"
              >
                <X aria-hidden="true" className="h-5 w-5" />
              </Button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-6">
            {receipt === null ? (
              <p id={TITLE_ID} className="text-sm text-[#334A66]">
                Receipt #{receiptId} is not in your vault.
              </p>
            ) : (
              <ReceiptDetailView receipt={receipt} today={today} variant="drawer" titleId={TITLE_ID} />
            )}
          </div>
        </DrawerPanel>
      </Sheet>
    </>
  );
}
