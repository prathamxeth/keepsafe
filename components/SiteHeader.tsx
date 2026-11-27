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
    <header className="panel mb-6 mt-4 flex flex-wrap items-center justify-between gap-4 px-4 py-3">
      <Link href="/" className="flex items-center gap-3 rounded-xl">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-[#6B9AD0] to-[#255387] text-white shadow-card">
          <Archive aria-hidden="true" className="h-5 w-5" />
        </span>
        <span>
          <BrandName className="text-lg font-semibold leading-tight text-[#0F1E33]">PaperTrail</BrandName>
          <span className="block text-xs text-[#4E6784]">From paper graveyard to living vault</span>
        </span>
      </Link>
      {children !== undefined && <div className="flex items-center gap-3">{children}</div>}
    </header>
  );
}
