import Link from 'next/link';
import { Badge, Glass } from 'open-glass-ui';
import { Repeat, TrendingUp, TriangleAlert } from 'lucide-react';
import type { ReceiptListItem } from '@/lib/db/queries';
import { CountdownBadge } from './CountdownBadge';
import { formatAmount, formatDate, formatDelta } from './format';

export interface ReceiptCardProps {
  receipt: ReceiptListItem;
  /** Today, 'YYYY-MM-DD' (UTC). */
  today: string;
  /** Where the card leads, usually the dashboard with this receipt's drawer open. */
  href: string;
  selected?: boolean;
}

/** Server component: one receipt in the vault grid. */
export function ReceiptCard({ receipt: r, today, href, selected = false }: ReceiptCardProps) {
  const total = formatAmount(r.total_minor, r.currency, r.minor_unit_exponent);
  const hike = formatDelta(r.price_hike_delta_minor, r.currency, r.minor_unit_exponent);
  const others = r.item_count > 1 ? ` +${r.item_count - 1} more` : '';
  const frame = selected
    ? '!border-[#3B74B4]/70 !bg-white/85 ring-2 ring-[#3B74B4]/25'
    : r.needs_review
      ? '!border-[#B86B00]/35 hover:!border-[#B86B00]/55 hover:!bg-white/85'
      : 'hover:!border-[#6B9AD0]/70 hover:!bg-white/85';

  return (
    <Glass
      as={Link}
      href={href}
      scroll={false}
      aria-current={selected ? 'true' : undefined}
      data-receipt-id={r.id}
      className={`panel block h-full p-4 transition-all duration-200 hover:-translate-y-0.5 ${frame}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`truncate font-semibold ${r.merchant === null ? 'italic text-[#4E6784]' : 'text-[#0F1E33]'}`}>
            {r.merchant ?? 'Unknown merchant'}
          </p>
          <p className="truncate text-sm text-[#4E6784]">
            {r.first_item ?? 'No line items'}
            {others}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`font-semibold tabular-nums ${total === null ? 'text-[#8F5400]' : 'text-[#0F1E33]'}`}>
            {total ?? 'Total unreadable'}
          </p>
          <p className="text-xs text-[#5B6E87]">
            {r.purchase_date === null ? 'No date' : <time dateTime={r.purchase_date}>{formatDate(r.purchase_date)}</time>}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {r.needs_review && (
          <Badge tone="warning" className="chip !border-[#B86B00]/35 !bg-[#B86B00]/10 !text-[#8F5400]">
            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" />
            Needs a quick look
          </Badge>
        )}
        {r.price_hike_detected && (
          <Badge tone="danger" className="chip !border-[#C42B45]/35 !bg-[#C42B45]/10 !text-[#A32139]">
            <TrendingUp aria-hidden="true" className="h-3.5 w-3.5" />
            Price up {hike}
          </Badge>
        )}
        {r.is_recurring && !r.price_hike_detected && (
          <Badge className="chip !border-[#9BA4B2]/60 !bg-white/60 !text-[#334A66]">
            <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
            Recurring
          </Badge>
        )}
        {r.return_deadline !== null && (
          <CountdownBadge kind="return" deadline={r.return_deadline} isEstimated={r.return_window_is_estimated} today={today} />
        )}
        {r.warranty_expires_on !== null && (
          <CountdownBadge kind="warranty" deadline={r.warranty_expires_on} isEstimated={r.warranty_is_estimated} today={today} />
        )}
        {r.source === 'seed' && <Badge className="chip !border-[#9BA4B2]/50 !bg-transparent !text-[#5B6E87]">Sample</Badge>}
      </div>
    </Glass>
  );
}
