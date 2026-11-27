// Async data loaders for Server Components in PAPERTRAIL_RUNTIME=cloudflare. The component tree and
// its props stay identical to local mode; only the database calls switch from sync SQLite to D1.
import { todayUtc } from '@/components/badgeState';
import { parseReceiptId } from '@/lib/ids';
import { ensureCloudDatabase } from './bootstrap';
import { cloudGetReceiptWithItems, cloudListOpenAlerts, cloudListReceipts, cloudVaultSummary, cloudVaultVersion } from '@/lib/db/cloudQueries';

export async function cloudDashboard(query: Record<string, string | string[] | undefined>) {
  const db = await ensureCloudDatabase();
  const today = todayUtc();
  const selectedId = parseReceiptId(query.receipt);
  const [receipts, alerts, summary, version, selected] = await Promise.all([
    cloudListReceipts(db),
    cloudListOpenAlerts(db, { deadlinesFrom: today, limit: 20 }),
    cloudVaultSummary(db, today),
    cloudVaultVersion(db),
    selectedId === null ? Promise.resolve(null) : cloudGetReceiptWithItems(db, selectedId),
  ]);
  return { today, receipts, alerts, summary, version, selectedId, selected };
}

export async function cloudReceipt(id: string) {
  const receiptId = parseReceiptId(id);
  if (receiptId === null) return { receiptId: null, receipt: null, today: todayUtc() };
  const receipt = await cloudGetReceiptWithItems(await ensureCloudDatabase(), receiptId);
  return { receiptId, receipt, today: todayUtc() };
}
