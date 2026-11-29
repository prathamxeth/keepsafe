import type { MetadataRoute } from 'next';

/**
 * The Web App Manifest. Once KeepSafe is installed as an app in a Chromium browser (Chrome,
 * Edge, Samsung Internet on Android; Chrome or Edge on ChromeOS and Windows), `share_target`
 * registers it in the OS share sheet, so shared PDFs, images and text post to the ingest endpoint.
 *
 * Limits worth knowing:
 *   - Only an installed app becomes a share target, and installing needs a secure origin: HTTPS,
 *     or http://localhost on the same machine. A plain http://<LAN-IP> origin cannot be installed.
 *   - Safari on iOS and macOS does not implement `share_target` (MDN browser-compat-data;
 *     webkit.org/b/194593). On Apple devices the Shortcut in the README posts to the same endpoint.
 *
 * Everything stays local: `start_url` and the share action are same-origin paths on the machine
 * running KeepSafe.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'KeepSafe Vault',
    short_name: 'KeepSafe',
    description: 'A local-first vault for receipts, bills and warranties.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#F4F7FB',
    theme_color: '#2F639D',
    categories: ['finance', 'productivity', 'utilities'],
    // Chromium's install criteria ask for 192px and 512px icons; the maskable one is full-bleed,
    // with the page inside the central safe zone, for adaptive launcher shapes on Android.
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
    // PWA shortcuts for quick actions from home screen
    shortcuts: [
      {
        name: 'Quick Fetch ID',
        short_name: 'Fetch ID',
        description: 'Quickly find and copy your ID documents',
        url: '/?fetch=id',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
      {
        name: 'PAN / Aadhaar',
        short_name: 'Identity',
        description: 'Access your PAN or Aadhaar',
        url: '/?fetch=identity',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
      {
        name: 'Add Document',
        short_name: 'Add',
        description: 'Add a new document to your vault',
        url: '/?action=upload',
        icons: [{ src: '/icon-192.png', sizes: '192x192' }],
      },
    ],
    share_target: {
      action: '/api/ingest/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          {
            name: 'files',
            accept: ['application/pdf', 'image/png', 'image/jpeg', '.pdf', '.png', '.jpg', '.jpeg'],
          },
        ],
      },
    },
  };
}
