'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Button, Glass } from 'open-glass-ui';
import { CircleCheck, CircleX, Copy, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import type { ShareOutcome } from '@/lib/api/shareTarget';

const MotionToast = motion.div as unknown as React.ComponentType<Record<string, unknown>>;

const OUTCOMES: Readonly<Record<ShareOutcome, { title: string; detail: string; icon: LucideIcon; tone: string }>> = {
  created: {
    title: 'Added from your share sheet',
    detail: 'The receipt is in your vault.',
    icon: CircleCheck,
    tone: '!border-[#0E8A5B]/35 !bg-[#E2F1EB] !text-[#0A6B47]',
  },
  needs_review: {
    title: 'Added, needs a quick look',
    detail: 'Some details were unclear. Take a quick look when you can.',
    icon: TriangleAlert,
    tone: '!border-[#B86B00]/35 !bg-[#F6EDE0] !text-[#8F5400]',
  },
  duplicate: {
    title: 'Already in your vault',
    detail: 'The same file was shared before, so nothing was added.',
    icon: Copy,
    tone: '!border-[#9BA4B2]/55 !bg-white/90 !text-[#334A66]',
  },
  rejected: {
    title: 'Not added',
    detail: 'Only PDF, PNG and JPEG files can be shared.',
    icon: CircleX,
    tone: '!border-[#C42B45]/35 !bg-[#F8E6E9] !text-[#A32139]',
  },
  failed: {
    title: 'Could not be read',
    detail: 'The shared file was quarantined so you can look at it.',
    icon: CircleX,
    tone: '!border-[#C42B45]/35 !bg-[#F8E6E9] !text-[#A32139]',
  },
  empty: {
    title: 'Nothing was shared',
    detail: 'The share sheet sent no file or text.',
    icon: TriangleAlert,
    tone: '!border-[#B86B00]/35 !bg-[#F6EDE0] !text-[#8F5400]',
  },
};

function isOutcome(value: string | null): value is ShareOutcome {
  return value !== null && Object.prototype.hasOwnProperty.call(OUTCOMES, value);
}

/**
 * The glass banner shown after an OS share sheet redirect to `/?shared=<outcome>`. Dismissing it
 * strips the parameter, so a reload does not bring it back, while `?receipt=<id>` is kept so the
 * drawer stays open.
 */
export function ShareToast() {
  const router = useRouter();
  const params = useSearchParams();
  const shared = params.get('shared');
  const [dismissed, setDismissed] = useState(false);

  // A new share replaces an old one, so a fresh outcome is always shown.
  useEffect(() => setDismissed(false), [shared]);

  if (!isOutcome(shared) || dismissed) return null;
  const outcome = OUTCOMES[shared];
  const Icon = outcome.icon;

  function dismiss(): void {
    setDismissed(true);
    const next = new URLSearchParams(params.toString());
    next.delete('shared');
    const query = next.toString();
    router.replace(query === '' ? '/' : `/?${query}`, { scroll: false });
  }

  return (
    <MotionToast
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 360, damping: 30 }}
    >
      <Glass role="status" className={`mb-4 flex items-start gap-3 !rounded-xl p-3.5 ${outcome.tone}`}>
        <Icon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{outcome.title}</p>
          <p className="text-xs opacity-80">{outcome.detail}</p>
        </div>
        <Button type="button" variant="ghost" aria-label="Dismiss share notice" className="!h-7 !w-7 !p-0" onClick={dismiss}>
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </Glass>
    </MotionToast>
  );
}
