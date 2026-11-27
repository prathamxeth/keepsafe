import type { Metadata, Viewport } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { GlassSystemProvider } from 'open-glass-ui';
import { BrowserWindow } from '@/components/BrowserWindow';
import { VaultSessionProvider } from '@/components/VaultSessionProvider';
import { isCloudflareRuntime } from '@/lib/db/driver';
import './globals.css';

// The photo's presence is checked on every local request, so every route (the 404 page included)
// agrees. `next dev` serves public/bg-sky.jpg as soon as it is added. `next start` only serves
// public/ files that existed when it started, so restart it after adding the photo (no rebuild).
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'PaperTrail',
  description: 'A local-first vault for receipts, bills and warranties.',
  // Without this the browser asks for /favicon.ico, which does not exist, and logs a 404.
  icons: { icon: '/icon.svg' },
};

export const viewport: Viewport = { themeColor: '#2F639D', colorScheme: 'light' };

/**
 * Local-only filesystem probe. The Cloudflare build must not import node:fs; public assets are
 * deployed there through ASSETS, so Cloudflare uses the gradient until the deploy contains a photo.
 */
async function skyPhotoStyle(): Promise<CSSProperties | undefined> {
  if (isCloudflareRuntime()) return undefined;
  const [{ existsSync }, { join }] = await Promise.all([import('node:fs'), import('node:path')]);
  return existsSync(join(process.cwd(), 'public', 'bg-sky.jpg')) ? ({ '--pt-sky-photo': "url('/bg-sky.jpg')" } as CSSProperties) : undefined;
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={await skyPhotoStyle()}>
        {/* The sky lives on <body> (globals.css), so the browser window floats over it. No Suspense
            boundary here: the page stays outside one so notFound() can send a 404 status. BrowserWindow
            wraps only its address bar, the part that reads searchParams. */}
        <GlassSystemProvider theme="light">
          <VaultSessionProvider>
            <BrowserWindow>
              <div className="px-4 pb-14 pt-2 sm:px-6 lg:px-8">{children}</div>
            </BrowserWindow>
          </VaultSessionProvider>
        </GlassSystemProvider>
      </body>
    </html>
  );
}
