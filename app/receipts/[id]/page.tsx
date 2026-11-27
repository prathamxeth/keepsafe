import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Button, Glass } from 'open-glass-ui';
import { ArrowLeft } from 'lucide-react';
import { todayUtc } from '@/components/badgeState';
import { ReceiptDetailView } from '@/components/ReceiptDetail';
import { SiteHeader } from '@/components/SiteHeader';
import { isCloudflareRuntime } from '@/lib/db/driver';
import { parseReceiptId } from '@/lib/ids';

export const dynamic = 'force-dynamic';

/** One receipt on its own page. Ask My Drawer citations link here. */
export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = isCloudflareRuntime()
    ? await (await import('@/lib/cloud/pages')).cloudReceipt(id)
    : await (async () => {
        const receiptId = parseReceiptId(id);
        if (receiptId === null) return { receiptId: null, receipt: null, today: todayUtc() };
        const [{ getDb }, { getReceiptWithItems }] = await Promise.all([import('@/lib/db/connection'), import('@/lib/db/queries')]);
        return { receiptId, receipt: getReceiptWithItems(getDb(), receiptId), today: todayUtc() };
      })();
  if (data.receiptId === null || data.receipt === null) notFound();
  const { receipt, today } = data;

  return (
    <>
      <SiteHeader brandHeading={false}>
        <Button as={Link} href="/" variant="quiet">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back to vault
        </Button>
      </SiteHeader>
      <Glass as="main" className="panel mx-auto max-w-3xl p-6 sm:p-8">
        <ReceiptDetailView receipt={receipt} today={today} variant="page" titleId="receipt-title" />
      </Glass>
    </>
  );
}
