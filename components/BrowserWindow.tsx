'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Dialog } from 'open-glass-ui';
import { ArrowLeft, ArrowRight, Home, Maximize2, Menu, Plus, RotateCw, ShieldCheck, X } from 'lucide-react';
import { ConnectDevicesPanel } from './DrawerPanel';

const MotionFrame = motion.div as unknown as React.ComponentType<Record<string, unknown>>;

/**
 * Tab outlines, drawn as SVG so the slanted sides and rounded shoulders stay exact at any width.
 * The active tab is open at the bottom so it joins the toolbar (its box overlaps the toolbar's top
 * border by one pixel). Strokes use `vector-effect: non-scaling-stroke`.
 */
const TAB_OUTLINE = 'M0 28C7 28 10 26 12 21L17 6.5C18.5 2.5 21 .5 26 .5H164C169 .5 171.5 2.5 173 6.5L178 21C180 26 183 28 190 28';
const TAB_FILL = `${TAB_OUTLINE}H0Z`;
const NEWTAB_OUTLINE = 'M0 20C3.5 20 5 18.5 6 15.5L8.5 5C9.5 2.5 11 .5 14.5 .5H17.5C21 .5 22.5 2.5 23.5 5L26 15.5C27 18.5 28.5 20 32 20';

function routeAddress(pathname: string, receipt: string | null): string {
  if (receipt !== null && /^[1-9][0-9]{0,15}$/.test(receipt)) return `papertrail://vault/receipts/${receipt}`;
  if (pathname === '/receipts' || pathname.startsWith('/receipts/')) {
    const id = pathname.split('/')[2];
    if (id) return `papertrail://vault/receipts/${id}`;
  }
  return 'papertrail://vault/local';
}

/**
 * The browser window floating over the sky, after the reference image: a neutral-grey tab strip
 * with three round controls, a trapezoid tab and a ghost new-tab, a toolbar with back, forward,
 * reload and home, a white address bar and a menu button, over a clear pane that shows the sky.
 * All colours, sizes and the shadow are CSS variables in app/globals.css (`--pt-*`, `.bw-*`).
 *
 * Navigation stays browser-native: back, forward, refresh and home call the Next router, while the
 * address bar accepts papertrail:// locations, query paths, and `ask ...` commands.
 *
 * Only the address bar reads the URL with useSearchParams(), so only it sits in a Suspense
 * boundary. The page (`children`) stays outside any boundary: a page that calls notFound() then
 * fails before the response starts, and Next can still send a 404 status instead of a 200.
 */
export function BrowserWindow({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="bw-stage">
      <div className="bw-window">
        <div className="bw-strip">
          <div aria-hidden="true" className="bw-controls">
            <i />
            <i />
            <i />
          </div>

          <div className="bw-tab">
            <svg aria-hidden="true" className="bw-tab-shape" viewBox="0 0 190 28" preserveAspectRatio="none">
              <path className="bw-tab-fill" d={TAB_FILL} />
              <path className="bw-tab-edge" d={TAB_OUTLINE} />
            </svg>
            <span className="bw-tab-title">PaperTrail Vault</span>
            <X aria-hidden="true" className="bw-tab-close" strokeWidth={2.4} />
          </div>

          <button type="button" aria-label="Open a quick-ingest tab" className="bw-newtab">
            <svg aria-hidden="true" className="bw-newtab-shape" viewBox="0 0 32 20" preserveAspectRatio="none">
              <path className="bw-newtab-fill" d={`${NEWTAB_OUTLINE}H0Z`} />
              <path className="bw-newtab-edge" d={NEWTAB_OUTLINE} />
            </svg>
            <Plus aria-hidden="true" className="bw-newtab-plus" strokeWidth={2.4} />
          </button>

          <Maximize2 aria-hidden="true" className="bw-expand" strokeWidth={2} />
        </div>

        <div role="toolbar" aria-label="Browser controls" className="bw-toolbar">
          <button type="button" aria-label="Back" className="bw-btn" onClick={() => router.back()}>
            <ArrowLeft aria-hidden="true" className="bw-icon" strokeWidth={2.6} />
          </button>
          <button type="button" aria-label="Forward" className="bw-btn bw-btn-muted" onClick={() => router.forward()}>
            <ArrowRight aria-hidden="true" className="bw-icon" strokeWidth={2.6} />
          </button>
          <button type="button" aria-label="Refresh" className="bw-btn" onClick={() => router.refresh()}>
            <RotateCw aria-hidden="true" className="bw-icon" strokeWidth={2.4} />
          </button>
          <button type="button" aria-label="Home" className="bw-btn" onClick={() => router.push('/')}>
            <Home aria-hidden="true" className="bw-icon" strokeWidth={2.2} />
          </button>

          {/* The empty white box keeps the toolbar's layout while a statically rendered page waits
              for the client to read the URL. Dynamic pages render the address bar on the server. */}
          <Suspense fallback={<div aria-hidden="true" className="bw-omnibox" />}>
            <AddressBar />
          </Suspense>

          <button type="button" aria-label="Open vault status menu" aria-expanded={menuOpen} className="bw-btn" onClick={() => setMenuOpen((open) => !open)}>
            <Menu aria-hidden="true" className="bw-icon" strokeWidth={2.6} />
          </button>

          {menuOpen && (
            <Dialog open aria-label="Vault status and devices" className="bw-menu">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-[#0F1E33]">
                  <ShieldCheck aria-hidden="true" className="h-4 w-4 text-[#2F639D]" />
                  Vault status &amp; devices
                </div>
                <button type="button" aria-label="Close vault status" className="bw-btn" onClick={() => setMenuOpen(false)}>
                  <X aria-hidden="true" className="bw-icon" />
                </button>
              </div>
              <p className="mb-4 rounded-xl bg-[#0E8A5B]/10 px-3 py-2 font-medium text-[#0A6B47]">Local-first mode · connected to SQLite</p>
              <ConnectDevicesPanel />
            </Dialog>
          )}
        </div>

        <MotionFrame className="bw-pane" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
          {children}
        </MotionFrame>
      </div>
    </div>
  );
}

/** The address bar: shows the vault location, and goes to a typed location or asks a typed question. */
function AddressBar() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const receipt = params.get('receipt');
  const location = useMemo(() => routeAddress(pathname, receipt), [pathname, receipt]);
  const [address, setAddress] = useState(location);
  useEffect(() => setAddress(location), [location]);

  function navigate(raw: string): void {
    const value = raw.trim();
    if (value === '' || value === location) return;
    if (value === 'papertrail://vault/local' || value === 'papertrail://vault') {
      router.push('/');
    } else {
      const receiptMatch = /^papertrail:\/\/vault\/receipts\/([1-9][0-9]{0,15})$/.exec(value);
      if (receiptMatch) router.push(`/?receipt=${receiptMatch[1]}`, { scroll: false });
      else if (value.startsWith('/')) router.push(value, { scroll: false });
      else if (value.startsWith('?')) router.push(`/${value}`, { scroll: false });
      else {
        window.dispatchEvent(new CustomEvent('papertrail:ask', { detail: { question: value } }));
      }
    }
  }

  return (
    <div className="bw-omnibox">
      <label htmlFor="papertrail-address" className="sr-only">Vault address or Ask command</label>
      <input
        id="papertrail-address"
        type="text"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            navigate(address);
          }
        }}
        spellCheck={false}
        className="bw-address"
      />
    </div>
  );
}
