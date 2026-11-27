import { Suspense } from 'react';
import { Glass } from 'open-glass-ui';
import { Inbox, ReceiptText } from 'lucide-react';
import { AlertsPanel } from '@/components/AlertsPanel';
import { AskBar } from '@/components/AskBar';
import { todayUtc } from '@/components/badgeState';
import { DashboardTabs } from '@/components/DashboardTabs';
import { DropZone } from '@/components/DropZone';
import { HeaderStatusControls } from '@/components/HeaderStatusControls';
import { PersonalVault } from '@/components/PersonalVault';
import { ReceiptCard } from '@/components/ReceiptCard';
import { ReceiptDrawer } from '@/components/ReceiptDrawer';
import { ShareToast } from '@/components/ShareToast';
import { SiteHeader } from '@/components/SiteHeader';
import { SummaryTiles } from '@/components/VaultSummary';
import { parseTokenSetting } from '@/lib/auth/token';
import { isCloudflareRuntime } from '@/lib/db/driver';
import { parseReceiptId } from '@/lib/ids';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The vault dashboard. `?receipt=<id>` opens that receipt in the side drawer. */
export default async function DashboardPage({ searchParams }: { searchParams: SearchParams }) {
  const tokenSetting = parseTokenSetting(process.env.PAPERTRAIL_SHARE_TOKEN);
  const shareTokenStatus = tokenSetting.mode === 'on' ? 'enabled' : tokenSetting.mode === 'invalid' ? 'invalid' : 'disabled';
  const query = await searchParams;
  const data = isCloudflareRuntime()
    ? await (await import('@/lib/cloud/pages')).cloudDashboard(query)
    : await (async () => {
        const [{ getDb }, queries] = await Promise.all([import('@/lib/db/connection'), import('@/lib/db/queries')]);
        const db = getDb();
        const today = todayUtc();
        const selectedId = parseReceiptId(query.receipt);
        return {
          today,
          receipts: queries.listReceipts(db),
          alerts: queries.listOpenAlerts(db, { deadlinesFrom: today, limit: 20 }),
          summary: queries.getVaultSummary(db, today),
          version: queries.getVaultVersion(db),
          selectedId,
          selected: selectedId === null ? null : queries.getReceiptWithItems(db, selectedId),
        };
      })();
  const { today, receipts, alerts, summary, version, selectedId, selected } = data;

  return (
    <>
      {/* While the receipt drawer is open, the dashboard behind it is inert: it cannot be focused,
          clicked or read by assistive tech, so keyboard focus stays in the modal drawer. */}
      <div inert={selectedId !== null}>
        <SiteHeader brandHeading>
          <HeaderStatusControls initialVersion={version} shareTokenStatus={shareTokenStatus} />
        </SiteHeader>

        <main className="space-y-6">
          <Suspense fallback={null}>
            <ShareToast />
          </Suspense>
          <SummaryTiles summary={summary} today={today} />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="min-w-0 space-y-6">
              <AskBar />

              <DashboardTabs
                receipts={
                <section aria-labelledby="receipts-title" className="space-y-3">
                  <div className="panel flex items-baseline justify-between gap-3 !rounded-xl px-4 py-2.5">
                    <h2 id="receipts-title" className="panel-title">
                      <ReceiptText aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
                      Your vault
                    </h2>
                    <p className="text-xs text-[#5B6E87]">
                      {summary.receipts} {summary.receipts === 1 ? 'receipt' : 'receipts'} · newest first
                    </p>
                  </div>
                  {receipts.length === 0 ? (
                    <Glass className="panel p-8 text-center">
                      <p className="text-sm text-[#334A66]">Your vault is empty.</p>
                      <p className="mt-1 text-xs text-[#5B6E87]">Drop a receipt or save a file to inbox-drop/ to get started.</p>
                    </Glass>
                  ) : (
                    <ul className="grid gap-3 sm:grid-cols-2">
                      {receipts.map((r) => (
                        <li key={r.id}>
                          <ReceiptCard receipt={r} today={today} href={`/?receipt=${r.id}`} selected={r.id === selectedId} />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                }
                vault={<PersonalVault />}
              />
            </div>

            <div className="space-y-6">
              <Glass as="section" aria-labelledby="add-title" className="panel space-y-4 p-5">
                <h2 id="add-title" className="panel-title">
                  <Inbox aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
                  Add receipts
                </h2>
                <DropZone />
                <p className="text-xs text-[#5B6E87]">
                  PDF, PNG and JPEG files saved to <code className="text-[#334A66]">inbox-drop/</code> are added automatically.
                </p>
              </Glass>
              <AlertsPanel alerts={alerts} today={today} canExport={summary.upcoming_deadlines > 0} />
            </div>
          </div>
        </main>
      </div>

      {selectedId !== null && <ReceiptDrawer receiptId={selectedId} receipt={selected} today={today} closeHref="/" />}
    </>
  );
}
