// Next.js 15 instrumentation hook. The dynamic import keeps chokidar and better-sqlite3
// out of non-Node runtimes, and the watcher itself has a global singleton guard.
export async function register(): Promise<void> {
  // Chokidar and a watched filesystem exist only in the local Node runtime. A Cloudflare Worker is
  // stateless; R2 ingestion happens through the API paths instead.
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.PAPERTRAIL_RUNTIME !== 'cloudflare') {
    const { startWatcher } = await import('./lib/watcher/startWatcher');
    startWatcher();
  }
}
