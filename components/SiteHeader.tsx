import Link from 'next/link';
import { Archive } from 'lucide-react';
import type { ReactNode } from 'react';

interface SiteHeaderProps {
  children?: ReactNode;
  /** The dashboard owns the document h1. Other pages supply their own h1 below the brand row. */
  brandHeading?: boolean;
}

/** Server component: the brand row shared by every page. `children` sits on the right. */
export function SiteHeader({ children, brandHeading = false }: SiteHeaderProps) {
  const BrandName = brandHeading ? 'h1' : 'p';
  return (
    <header className="panel mb-6 mt-4 flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
      <Link href="/" className="flex items-center gap-3.5 rounded-xl">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#6B9AD0] to-[#255387] text-white shadow-card">
          <Archive aria-hidden="true" className="h-5 w-5" />
        </span>
        <span className="min-w-0">
          <BrandName className="text-lg font-semibold leading-none text-[#0F1E33]">KeepSafe</BrandName>
          <span className="mt-1 block text-xs leading-tight text-[#4E6784]">Your private safe for bills, warranties, and important IDs</span>
        </span>
      </Link>
      {children !== undefined && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}
