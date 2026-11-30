import { Glass } from 'open-glass-ui';
import { SiteHeader } from '@/components/SiteHeader';

function SkeletonCard() {
  return (
    <Glass className="panel space-y-3 p-4" aria-hidden="true">
      <span className="block h-4 w-2/3 animate-pulse rounded bg-[#9BA4B2]/25" />
      <span className="block h-3 w-1/2 animate-pulse rounded bg-[#9BA4B2]/20" />
      <span className="block h-14 w-full animate-pulse rounded-xl bg-[#9BA4B2]/15" />
    </Glass>
  );
}

/** Keeps route transitions calm while the receipt and document lists are read. */
export default function Loading() {
  return (
    <>
      <SiteHeader brandHeading>
        <span className="h-8 w-28 animate-pulse rounded-xl bg-white/45" />
      </SiteHeader>
      <main className="space-y-6" aria-label="Loading KeepSafe">
        <div className="grid gap-3 sm:grid-cols-3">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-3">
            <SkeletonCard />
            <div className="grid gap-3 sm:grid-cols-2"><SkeletonCard /><SkeletonCard /></div>
          </div>
          <div className="space-y-3"><SkeletonCard /><SkeletonCard /></div>
        </div>
      </main>
    </>
  );
}
