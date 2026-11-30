const cloudflare = process.env.PAPERTRAIL_RUNTIME === 'cloudflare';

// `next dev` can use Wrangler's local D1/R2 bindings after the optional Cloudflare package is
// installed. Local-first development deliberately does not require that package.
// At build time the config is evaluated by Next before any framework import, and the dynamic
// import keeps the try/catch out of the build graph.
if (cloudflare && process.env.NODE_ENV !== 'production') {
  try {
    const { initOpenNextCloudflareForDev } = await import('@opennextjs/cloudflare');
    initOpenNextCloudflareForDev();
  } catch (error) {
    throw new Error('PAPERTRAIL_RUNTIME=cloudflare needs @opennextjs/cloudflare. Run the install command in README.md.', { cause: error });
  }
}

const production = process.env.NODE_ENV === 'production';

// Content-Security-Policy. Next.js emits inline bootstrap scripts and the app uses inline styles, so
// both need 'unsafe-inline'. 'unsafe-eval' is added only for `next dev` (React refresh needs it).
// blob: serves the browser-side document downloads and the PDF.js fake worker; data: serves inline
// images and fonts. connect-src allows same-origin API calls and Gemini.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${production ? '' : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://generativelanguage.googleapis.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
  // Browsers ignore this over plain HTTP, so http://127.0.0.1 and LAN HTTP keep working.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Local mode loads native better-sqlite3 and the PDF/OCR worker files from node_modules. A Worker
  // must never externalize those packages; its routes use lib/cloud/* instead.
  serverExternalPackages: cloudflare ? [] : ['better-sqlite3', 'chokidar', 'pdfjs-dist', 'tesseract.js'],
};

export default nextConfig;
