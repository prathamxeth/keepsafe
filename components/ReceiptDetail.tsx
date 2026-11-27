import Link from 'next/link';
import { Button, Glass } from 'open-glass-ui';
import { CalendarPlus, Repeat, TrendingUp, TriangleAlert } from 'lucide-react';
import type { ReceiptDetail } from '@/lib/db/queries';
import { daysLeft } from './badgeState';
import { CountdownBadge } from './CountdownBadge';
import { formatAmount, formatDate, formatDelta } from './format';
import { METHOD_LABELS, reviewReasonLabel, SOURCE_LABELS } from './labels';

export interface ReceiptDetailViewProps {
  receipt: ReceiptDetail;
  /** Today, 'YYYY-MM-DD' (UTC). */
  today: string;
  /** In the dashboard drawer, links to other receipts open them in the drawer. */
  variant: 'drawer' | 'page';
  /** id for the heading, so the surrounding region can be labelled by it. */
  titleId: string;
}

interface DeadlineRow {
  kind: 'return' | 'warranty';
  date: string;
  days: number | null;
  estimated: boolean;
}

const ESTIMATE_NOTE = {
  return: 'Estimated: standard 30-day policy assumed, not printed on the receipt.',
  warranty: 'Estimated: standard 365-day warranty assumed, not printed on the receipt.',
} as const;

/** Server component: everything stored for one receipt. Values are shown exactly as stored. */
export function ReceiptDetailView({ receipt: r, today, variant, titleId }: ReceiptDetailViewProps) {
  const Title = variant === 'page' ? 'h1' : 'h2';
  const SectionTitle = variant === 'page' ? 'h2' : 'h3';
  const money = (minor: number | null): string | null => formatAmount(minor, r.currency, r.minor_unit_exponent);
  const linkTo = (id: number): string => (variant === 'drawer' ? `/?receipt=${id}` : `/receipts/${id}`);
  const total = money(r.total_minor);
  const hikeAlert = r.alerts.find((a) => a.type === 'price_hike');

  const deadlines: DeadlineRow[] = [];
  if (r.return_deadline !== null) {
    deadlines.push({ kind: 'return', date: r.return_deadline, days: r.return_window_days, estimated: r.return_window_is_estimated });
  }
  if (r.warranty_expires_on !== null) {
    deadlines.push({ kind: 'warranty', date: r.warranty_expires_on, days: r.warranty_days, estimated: r.warranty_is_estimated });
  }
  // AC 3.1: a calendar alert is offered while a return window or warranty is still active.
  const active = deadlines.filter((d) => daysLeft(today, d.date) >= 0);

  return (
    <article className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Title id={titleId} className={`text-xl font-semibold ${r.merchant === null ? 'italic text-[#334A66]' : 'text-[#0F1E33]'}`}>
            {r.merchant ?? 'Unknown merchant'}
          </Title>
          <p className="mt-1 text-sm text-[#4E6784]">
            {r.purchase_date === null ? 'Purchase date not readable' : <time dateTime={r.purchase_date}>{formatDate(r.purchase_date)}</time>}
            <span aria-hidden="true"> · </span>
            {SOURCE_LABELS[r.source]}
          </p>
        </div>
        <p className={`text-2xl font-semibold tabular-nums ${total === null ? 'text-[#B86B00]' : 'text-[#0F1E33]'}`}>
          {total ?? 'Total unreadable'}
        </p>
      </header>

      {r.needs_review && (
        <Glass as="section" aria-label="Needs review" className="!rounded-xl !border-[#B86B00]/35 !bg-[#B86B00]/10 p-4 !shadow-none">
          <p className="flex items-center gap-2 font-medium text-[#8F5400]">
            <TriangleAlert aria-hidden="true" className="h-4 w-4" />
            Needs review
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-sm text-[#5E3800]">
            {r.review_reasons.map((reason) => (
              <li key={reason}>{reviewReasonLabel(reason)}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-[#6E4300]">Values are shown exactly as read. Nothing was estimated or filled in.</p>
        </Glass>
      )}

      {r.price_hike_detected && (
        <Glass as="section" aria-label="Price increase" className="!rounded-xl !border-[#C42B45]/35 !bg-[#C42B45]/10 p-4 !shadow-none">
          <p className="flex items-center gap-2 font-medium text-[#A32139]">
            <TrendingUp aria-hidden="true" className="h-4 w-4" />
            Price went up {formatDelta(r.price_hike_delta_minor, r.currency, r.minor_unit_exponent)}
          </p>
          {hikeAlert !== undefined && <p className="mt-1 text-sm text-[#8E1C31]">{hikeAlert.message.replace(' -> ', ' → ')}</p>}
          {hikeAlert?.related_receipt_id != null && (
            <Link href={linkTo(hikeAlert.related_receipt_id)} scroll={false} className="mt-2 inline-block text-sm text-[#A32139] underline underline-offset-4 hover:text-[#7E162B]">
              Compare with the previous invoice (#{hikeAlert.related_receipt_id})
            </Link>
          )}
        </Glass>
      )}
      {r.is_recurring && !r.price_hike_detected && (
        <p className="flex items-center gap-2 text-sm text-[#334A66]">
          <Repeat aria-hidden="true" className="h-4 w-4" />
          Recurring bill. The price is unchanged since the previous one.
        </p>
      )}

      <section aria-labelledby={`${titleId}-deadlines`} className="space-y-3">
        <SectionTitle id={`${titleId}-deadlines`} className="panel-title">
          Deadlines
        </SectionTitle>
        {deadlines.length === 0 ? (
          <p className="text-sm text-[#4E6784]">
            {r.purchase_date === null
              ? 'No deadlines: the purchase date could not be read, and it is never guessed.'
              : 'No return window or warranty applies to this receipt.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {deadlines.map((d) => (
              <li key={d.kind} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#9BA4B2]/55 bg-white/55 p-3">
                <div>
                  <p className="text-sm text-[#172B46]">
                    {d.kind === 'return' ? 'Return window ends' : 'Warranty expires'}{' '}
                    <time dateTime={d.date}>{formatDate(d.date)}</time>
                    {d.days !== null && <span className="text-[#4E6784]"> · {d.days} days from purchase</span>}
                  </p>
                  <p className="text-xs text-[#5B6E87]">{d.estimated ? ESTIMATE_NOTE[d.kind] : 'Printed on the receipt.'}</p>
                </div>
                <CountdownBadge kind={d.kind} deadline={d.date} isEstimated={d.estimated} today={today} />
              </li>
            ))}
          </ul>
        )}
        {active.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {active.map((d) => (
              <Button
                key={d.kind}
                as="a"
                href={`/api/receipts/${r.id}/calendar.ics?kind=${d.kind}`}
                download
                variant="quiet"
                className="!text-xs"
              >
                <CalendarPlus aria-hidden="true" className="h-4 w-4" />
                {d.kind === 'return' ? 'Return reminder' : 'Warranty reminder'} (.ics)
              </Button>
            ))}
            {active.length === 2 && (
              <Button as="a" href={`/api/receipts/${r.id}/calendar.ics?kind=all`} download variant="quiet" className="!text-xs">
                <CalendarPlus aria-hidden="true" className="h-4 w-4" />
                Both (.ics)
              </Button>
            )}
            <span className="text-xs text-[#5B6E87]">Reminders go off 3 days before.</span>
          </div>
        ) : (
          deadlines.length > 0 && <p className="text-xs text-[#5B6E87]">These deadlines have passed, so there is nothing to add to a calendar.</p>
        )}
      </section>

      <section aria-labelledby={`${titleId}-items`} className="space-y-2">
        <SectionTitle id={`${titleId}-items`} className="panel-title">
          Items
        </SectionTitle>
        <table className="w-full text-sm">
          <thead className="sr-only">
            <tr>
              <th scope="col">Item</th>
              <th scope="col">Quantity</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            {r.line_items.length === 0 && (
              <tr>
                <td colSpan={3} className="py-2 text-[#4E6784]">
                  No line items were read.
                </td>
              </tr>
            )}
            {r.line_items.map((item) => (
              <tr key={item.position} className="border-b border-[#9BA4B2]/40">
                <td className="py-2 pr-3 text-[#172B46]">{item.description}</td>
                <td className="py-2 text-right tabular-nums text-[#4E6784]">{item.quantity > 1 ? `×${item.quantity}` : ''}</td>
                <td className={`py-2 pl-3 text-right tabular-nums ${item.amount_minor < 0 ? 'text-[#0A6B47]' : 'text-[#172B46]'}`}>
                  {money(item.amount_minor) ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="text-[#334A66]">
            <tr>
              <th scope="row" colSpan={2} className="pt-3 text-left font-normal">
                Tax
              </th>
              <td className="pt-3 text-right tabular-nums">{r.tax_minor === null ? 'Not printed' : money(r.tax_minor)}</td>
            </tr>
            <tr>
              <th scope="row" colSpan={2} className="pt-1 text-left font-normal">
                Tip
              </th>
              <td className="pt-1 text-right tabular-nums">{r.tip_minor === null ? 'Not printed' : money(r.tip_minor)}</td>
            </tr>
            <tr className="text-[#0F1E33]">
              <th scope="row" colSpan={2} className="pt-2 text-left font-semibold">
                Total
              </th>
              <td className={`pt-2 text-right font-semibold tabular-nums ${total === null ? 'text-[#8F5400]' : ''}`}>{total ?? 'Not readable'}</td>
            </tr>
          </tfoot>
        </table>
        <BalanceLine receipt={r} format={money} />
      </section>

      <section aria-labelledby={`${titleId}-source`}>
        <SectionTitle id={`${titleId}-source`} className="sr-only">
          Source
        </SectionTitle>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs text-[#5B6E87]">
          <dt>File</dt>
          <dd className="truncate text-[#4E6784]">{r.original_filename}</dd>
          <dt>Read by</dt>
          <dd className="text-[#4E6784]">
            {METHOD_LABELS[r.extraction_method]} · confidence {r.confidence}/100
          </dd>
          <dt>Added</dt>
          <dd className="text-[#4E6784]">
            <time dateTime={r.created_at}>{formatDate(r.created_at.slice(0, 10))}</time>
          </dd>
        </dl>
      </section>
    </article>
  );
}

/** AC 2.1: whether the items, tax and tip add up to the total, within one minor unit. */
function BalanceLine({ receipt: r, format }: { receipt: ReceiptDetail; format: (minor: number | null) => string | null }) {
  if (r.total_minor === null) {
    return <p className="text-xs text-[#8F5400]">Not checked: the total could not be read.</p>;
  }
  const delta = r.balance_delta_minor;
  if (delta === 0) return <p className="text-xs text-[#0A6B47]">The items, tax and tip add up to the total.</p>;
  const off = format(Math.abs(delta));
  const direction = delta > 0 ? 'more' : 'less';
  const withinTolerance = Math.abs(delta) <= 1;
  return (
    <p className={`text-xs ${withinTolerance ? 'text-[#0A6B47]' : 'text-[#8F5400]'}`}>
      The total is {off} {direction} than the items, tax and tip
      {withinTolerance ? ', within the allowed rounding of one minor unit.' : '.'}
    </p>
  );
}
