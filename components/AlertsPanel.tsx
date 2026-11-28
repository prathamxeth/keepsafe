import Link from 'next/link';
import { Badge, Button, Glass } from 'open-glass-ui';
import { BellRing, CalendarPlus, RotateCcw, ShieldCheck, TrendingUp, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { OpenAlertRow } from '@/lib/db/queries';
import { CountdownBadge } from './CountdownBadge';
import { formatDelta } from './format';
import { reviewReasonLabel } from './labels';

export interface AlertsPanelProps {
  alerts: OpenAlertRow[];
  today: string;
  /** True when there is at least one upcoming deadline, so the bulk .ics download has events. */
  canExport: boolean;
}

const SEVERITY_ICON_CLASSES = {
  critical: 'bg-[#C42B45]/12 text-[#C42B45]',
  warning: 'bg-[#B86B00]/12 text-[#B86B00]',
  info: 'bg-[#3B74B4]/12 text-[#2F639D]',
} as const;

/** Server component: open alerts, most severe first, each leading to its receipt. */
export function AlertsPanel({ alerts, today, canExport }: AlertsPanelProps) {
  return (
    <Glass as="section" aria-labelledby="alerts-title" className="panel p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="alerts-title" className="panel-title">
          <BellRing aria-hidden="true" className="h-4 w-4 text-[#B86B00]" />
          Alerts
        </h2>
        {canExport && (
          <Button
            as="a"
            href="/api/calendar.ics"
            download
            variant="ghost"
            className="!gap-1 !px-2 !py-1 !text-xs !font-medium !text-[#2F639D] hover:!text-[#255387]"
          >
            <CalendarPlus aria-hidden="true" className="h-3.5 w-3.5" />
            Save upcoming reminders
          </Button>
        )}
      </div>
      {alerts.length === 0 ? (
        <p className="mt-4 text-sm text-[#4E6784]">Nothing needs your attention.</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <AlertItem alert={alert} today={today} />
            </li>
          ))}
        </ul>
      )}
    </Glass>
  );
}

function AlertItem({ alert: a, today }: { alert: OpenAlertRow; today: string }) {
  let icon: LucideIcon;
  let title: string;
  let detail: string | null = null;
  switch (a.type) {
    case 'price_hike':
      icon = TrendingUp;
      title = `Price up ${formatDelta(a.delta_minor, a.currency, a.minor_unit_exponent) ?? ''}`.trim();
      // The stored message starts with the merchant, which the line above already shows.
      detail = (a.merchant !== null && a.message.startsWith(`${a.merchant}: `) ? a.message.slice(a.merchant.length + 2) : a.message).replace(
        ' -> ',
        ' → ',
      );
      break;
    case 'needs_review':
      icon = TriangleAlert;
      title = 'Needs a quick look';
      detail = a.review_reasons.length > 0 ? a.review_reasons.map(reviewReasonLabel).join('. ') : 'Check the details of this receipt.';
      break;
    case 'return_window':
      icon = RotateCcw;
      title = 'Return window';
      break;
    default:
      icon = ShieldCheck;
      title = 'Warranty';
  }
  const Icon = icon;
  const isDeadline = a.type === 'return_window' || a.type === 'warranty_expiry';

  return (
    <Link
      href={`/?receipt=${a.receipt_id}`}
      scroll={false}
      className="flex gap-3 rounded-xl border border-[#9BA4B2]/55 bg-white/55 p-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-[#6B9AD0]/70 hover:bg-white/85"
    >
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${SEVERITY_ICON_CLASSES[a.severity]}`}>
        <Icon aria-hidden="true" className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-[#0F1E33]">{title}</span>
          {a.severity === 'critical' && (
            <Badge tone="danger" className="chip !border-[#C42B45]/35 !bg-[#C42B45]/10 !text-[#A32139]">
              Critical
            </Badge>
          )}
        </span>
        <span className="block truncate text-xs text-[#4E6784]">
          {a.merchant ?? 'Unknown merchant'}
          {a.first_item !== null && ` · ${a.first_item}`}
        </span>
        {detail !== null && <span className="mt-1 block text-xs text-[#334A66]">{detail}</span>}
        {isDeadline && a.due_on !== null && (
          <span className="mt-2 block">
            <CountdownBadge
              kind={a.type === 'return_window' ? 'return' : 'warranty'}
              deadline={a.due_on}
              isEstimated={a.is_estimated}
              today={today}
            />
          </span>
        )}
      </span>
    </Link>
  );
}
