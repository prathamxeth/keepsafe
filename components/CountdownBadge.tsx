import { Badge } from 'open-glass-ui';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import { badgeTone, countdownLabel, daysLeft, type BadgeTone } from './badgeState';
import { formatDate } from './format';

/** Status colours tuned for light liquid glass: emerald active, amber expiring, slate expired. */
// Text uses the darker shade of each hue (not the fill hue) so it clears WCAG AA 4.5:1 on a glass
// card over the deep-blue sky; the lighter hue stays as the border and tint.
export const TONE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  emerald: '!border-[#0E8A5B]/35 !bg-[#0E8A5B]/10 !text-[#0A6B47]',
  amber: '!border-[#B86B00]/35 !bg-[#B86B00]/10 !text-[#8F5400]',
  muted: '!border-[#5B6E87]/35 !bg-[#5B6E87]/10 !text-[#4A5B70]',
};

export const TONE_NAMES: Readonly<Record<BadgeTone, string>> = { emerald: 'positive', amber: 'warning', muted: 'neutral' };

export interface CountdownBadgeProps {
  kind: 'return' | 'warranty';
  /** The deadline, 'YYYY-MM-DD'. */
  deadline: string;
  isEstimated: boolean;
  /** Today, 'YYYY-MM-DD' (UTC). */
  today: string;
}

/** Server component: emerald above 14 days left, amber at 14 or fewer, muted once passed. */
export function CountdownBadge({ kind, deadline, isEstimated, today }: CountdownBadgeProps) {
  const left = daysLeft(today, deadline);
  const tone = badgeTone(left);
  const Icon = kind === 'return' ? RotateCcw : ShieldCheck;
  const name = kind === 'return' ? 'Return' : 'Warranty';
  const verb = left < 0 ? 'ended' : kind === 'return' ? 'window ends' : 'expires';
  const description =
    `${name} ${verb} ${formatDate(deadline)}: ${countdownLabel(left).toLowerCase()}` +
    (isEstimated ? '. Estimated, not printed on the receipt.' : '.');

  return (
    <Badge tone={TONE_NAMES[tone]} className={`chip ${TONE_CLASSES[tone]}`} title={description} data-tone={tone}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      <span aria-hidden="true">{name}</span>
      <span aria-hidden="true" className="opacity-50">
        ·
      </span>
      <span aria-hidden="true" className="tabular-nums">
        {countdownLabel(left)}
      </span>
      {isEstimated && (
        <span aria-hidden="true" className="rounded bg-[#0F1E33]/10 px-1 text-[10px] font-semibold uppercase tracking-wider">
          est
        </span>
      )}
      <span className="sr-only">{description}</span>
    </Badge>
  );
}
