import type { Metadata, Viewport } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { BACKGROUND_PANE_CSS_VARIABLES } from '@/lib/ui/paneLayout';
import { GlassSystemProvider } from 'open-glass-ui';
import { VaultSessionProvider } from '@/components/VaultSessionProvider';
import './globals.css';

// Pages read the live vault on every request, so no route is prerendered.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'KeepSafe',
  description: 'A local-first vault for receipts, bills and warranties.',
  // Without this the browser asks for /favicon.ico, which does not exist, and logs a 404.
  icons: { icon: '/icon.svg' },
};

export const viewport: Viewport = { themeColor: '#2F639D', colorScheme: 'light' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* public/bg-sky.jpg is the whole window: globals.css paints it on <body>, browser frame and
            address bar included. .pane-frame sits exactly on the blank pane of that picture, below the
            address bar, and .pane-scroll scrolls the page inside it. No Suspense boundary here: the
            page stays outside one so notFound() can still send a 404 status. */}
        <GlassSystemProvider theme="light">
          <VaultSessionProvider>
            <div className="pane-frame" style={BACKGROUND_PANE_CSS_VARIABLES as CSSProperties}>
              <div className="pane-scroll pb-6">
                <div className="px-4 pb-14 pt-2 sm:px-6 lg:px-8">{children}</div>
              </div>
            </div>
          </VaultSessionProvider>
        </GlassSystemProvider>
      </body>
    </html>
  );
}
