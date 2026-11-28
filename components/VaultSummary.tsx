import { Glass } from 'open-glass-ui';
import { CalendarClock, ReceiptText, TrendingUp, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { VaultSummary } from '@/lib/db/queries';
import { badgeTone, countdownLabel, daysLeft } from './badgeState';
import { formatDate } from './format';

interface Tile {
  label: string;
  value: number;
  hint: string;
  icon: LucideIcon;
  /** Classes for the value and icon when the tile has something to report. */
  accent: string;
  /** Fill of the status bar under the tile, 0 to 100. */
  fill: number;
  bar: string;
}

const HINT_TONE = { emerald: 'text-[#0A6B47]', amber: 'text-[#8F5400]', muted: 'text-[#5B6E87]' } as const;

/** A share of the vault, as a percentage, for the animated status bar. */
function share(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.max(6, Math.min(100, Math.round((part / whole) * 100)));
}

/** Server component: the four counts at the top of the dashboard, each with a status bar. */
export function SummaryTiles({ summary, today }: { summary: VaultSummary; today: string }) {
  const next = summary.next_deadline;
  const nextTone = next === null ? 'muted' : badgeTone(daysLeft(today, next));
  const tiles: Tile[] = [
    {
      label: 'Receipts',
      value: summary.receipts,
      hint: 'in your vault',
      icon: ReceiptText,
      accent: 'text-[#0F1E33]',
      fill: summary.receipts > 0 ? 100 : 0,
      bar: 'bg-[#3B74B4]',
    },
    {
      label: 'Upcoming deadlines',
      value: summary.upcoming_deadlines,
      hint: next === null ? 'none ahead' : `next ${formatDate(next)}, ${countdownLabel(daysLeft(today, next)).toLowerCase()}`,
      icon: CalendarClock,
      accent: summary.upcoming_deadlines > 0 ? 'text-[#0E8A5B]' : 'text-[#0F1E33]',
      fill: share(summary.upcoming_deadlines, Math.max(summary.receipts, summary.upcoming_deadlines)),
      bar: nextTone === 'amber' ? 'bg-[#B86B00]' : 'bg-[#0E8A5B]',
    },
    {
      label: 'Bill increases',
      value: summary.open_price_hikes,
      hint: 'on recurring bills',
      icon: TrendingUp,
      accent: summary.open_price_hikes > 0 ? 'text-[#C42B45]' : 'text-[#0F1E33]',
      fill: share(summary.open_price_hikes, summary.receipts),
      bar: 'bg-[#C42B45]',
    },
    {
      label: 'Needs a quick look',
      value: summary.needs_review,
      // "Everything looks good" would be untrue while any receipt still needs checking.
      hint: summary.needs_review === 0 ? 'everything looks good' : 'some details to check',
      icon: TriangleAlert,
      accent: summary.needs_review > 0 ? 'text-[#B86B00]' : 'text-[#0F1E33]',
      fill: share(summary.needs_review, summary.receipts),
      bar: 'bg-[#B86B00]',
    },
  ];

  return (
    <section aria-label="Vault summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <Glass key={t.label} className="panel p-4">
          <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#5B6E87]">
            <t.icon aria-hidden="true" className={`h-4 w-4 ${t.value > 0 ? t.accent : 'text-[#5B6E87]'}`} />
            {t.label}
          </p>
          <p className={`mt-2 text-3xl font-semibold tabular-nums ${t.value > 0 ? t.accent : 'text-[#0F1E33]'}`}>{t.value}</p>
          <p className={`mt-1 truncate text-xs ${t.label === 'Upcoming deadlines' && next !== null ? HINT_TONE[nextTone] : 'text-[#5B6E87]'}`}>
            {t.hint}
          </p>
          {/* A static width keeps server output deterministic; the CSS transition animates changes. */}
          <span aria-hidden="true" className="mt-3 block h-1 overflow-hidden rounded-full bg-[#0F1E33]/8">
            <span className={`block h-full rounded-full transition-[width] duration-700 ease-out ${t.bar}`} style={{ width: `${t.fill}%` }} />
          </span>
        </Glass>
      ))}
    </section>
  );
}
