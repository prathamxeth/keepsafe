import { Glass } from 'open-glass-ui';
import { Sparkles } from 'lucide-react';

export const WELCOME_STEPS = [
  'Drop a receipt or ID',
  'KeepSafe organizes dates automatically',
  'Get reminders before anything expires',
] as const;

/** Server component: the first-run guide shown in place of the receipt list while it is empty. */
export function EmptyVaultWelcome() {
  return (
    <Glass as="section" aria-labelledby="welcome-title" className="panel p-6 sm:p-8">
      <h3 id="welcome-title" className="flex items-center justify-center gap-2 text-base font-semibold text-[#0F1E33]">
        <Sparkles aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
        Welcome to KeepSafe
      </h3>
      <p className="mt-1 text-center text-sm text-[#4E6784]">Getting started takes three steps.</p>
      {/* role="list" keeps the list announced in Safari, which drops it when list-style is none. */}
      <ol role="list" className="mt-5 grid gap-3 sm:grid-cols-3">
        {WELCOME_STEPS.map((step, index) => (
          <li key={step} className="flex items-start gap-3 rounded-xl border border-[#9BA4B2]/45 bg-white/55 p-3 text-sm text-[#172B46]">
            <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#3B74B4]/12 text-xs font-semibold text-[#255387]">
              {index + 1}.
            </span>
            <span className="pt-0.5">{step}</span>
          </li>
        ))}
      </ol>
    </Glass>
  );
}
