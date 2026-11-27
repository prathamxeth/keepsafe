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

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Local mode loads native better-sqlite3 and the PDF/OCR worker files from node_modules. A Worker
  // must never externalize those packages; its routes use lib/cloud/* instead.
  serverExternalPackages: cloudflare ? [] : ['better-sqlite3', 'chokidar', 'pdfjs-dist', 'tesseract.js'],
};

export default nextConfig;
