// Compatibility entry point named by the PaperTrail design and instrumentation contract.
// The implementation lives with the other ingestion code in lib/ingest/watcher.ts.
export {
  ACCEPTED_EXTENSIONS,
  TEMP_SUFFIX_RE,
  ignored,
  startWatcher,
} from '../ingest/watcher';
export type { WatcherInstance, WatcherOptions } from '../ingest/watcher';
