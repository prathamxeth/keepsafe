'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Closes the receipt drawer on Escape by going to `href`. Renders nothing. */
export function CloseOnEscape({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) router.push(href, { scroll: false });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [href, router]);
  return null;
}
