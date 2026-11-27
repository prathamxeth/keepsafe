import type { Metadata, Viewport } from 'next';
import type { CSSProperties, ReactNode } from 'react';
import { GlassSystemProvider } from 'open-glass-ui';
import { BrowserWindow } from '@/components/BrowserWindow';
import { VaultSessionProvider } from '@/components/VaultSessionProvider';
import './globals.css';

// The exact reference image is a public static asset and is used unchanged in every runtime.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'PaperTrail',
  description: 'A local-first vault for receipts, bills and warranties.',
  // Without this the browser asks for /favicon.ico, which does not exist, and logs a 404.
  icons: { icon: '/icon.svg' },
};

export const viewport: Viewport = { themeColor: '#2F639D', colorScheme: 'light' };

/** The exact background image is a public static asset in every runtime. */
function skyPhotoStyle(): CSSProperties {
  return { '--pt-sky-photo': "url('/bg-sky.jpg')" } as CSSProperties;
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
