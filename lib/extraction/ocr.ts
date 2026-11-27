// OCR tier: turns an image, or a PDF with no text layer, into text. The text then goes
// through the same deterministic parsers as every other source. The engine is injectable
// so tests never start tesseract.js. Offline note: tesseract.js downloads its language
// data on first use unless OCR_LANG_PATH points at a directory that already holds
// `eng.traineddata`, so set it for a machine with no network.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeWhitespace } from './normalizeText';

export type OcrDocType = 'png' | 'jpeg' | 'pdf';

export interface OcrInput {
  bytes: Uint8Array;
  type: OcrDocType;
}

export interface OcrEngine {
  /** Text read from the document, or null when nothing readable was found. Throws on engine failure. */
  recognize(input: OcrInput): Promise<string | null>;
  close?(): Promise<void>;
}

export class OcrError extends Error {
  /**
   * True when trying again could work (the worker crashed or did not start). False when the
   * document itself cannot be read, such as a corrupt PDF, so a retry would fail the same way.
   */
  readonly transient: boolean;
  constructor(message: string, options?: { cause?: unknown; transient?: boolean }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'OcrError';
    this.transient = options?.transient ?? true;
  }
}

/** Pages rendered from a scanned PDF. OCR is CPU-heavy, so later pages are ignored. */
export const MAX_OCR_PDF_PAGES = 5;
/** Render scale for scanned PDFs. 2 is about 144 dpi for a 72 dpi PDF page. */
const RASTER_SCALE = 2;

/**
 * Renders PDF pages to PNG with pdfjs-dist. In Node, pdfjs draws on @napi-rs/canvas, which
 * pdfjs-dist installs as an optional dependency. Throws OcrError when it is missing or the
 * PDF cannot be read.
 */
export async function rasterizePdf(bytes: Uint8Array, maxPages = MAX_OCR_PDF_PAGES): Promise<Uint8Array[]> {
  let doc: Awaited<ReturnType<typeof openPdf>> | undefined;
  try {
    doc = await openPdf(bytes);
    const factory = doc.canvasFactory as {
      create(w: number, h: number): { canvas: { toBuffer?: (mime: string) => Uint8Array }; context: unknown };
    };
    const pages: Uint8Array[] = [];
    const count = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: RASTER_SCALE });
      const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      if (typeof canvas.toBuffer !== 'function') throw new Error('canvas cannot export PNG');
      // pdfjs-dist types demand a DOM canvas context, which Node's canvas does not declare.
      await page.render({ canvasContext: context, viewport, canvas } as never).promise;
      pages.push(canvas.toBuffer('image/png'));
    }
    if (pages.length === 0) throw new Error('PDF has no pages');
    return pages;
  } catch (e) {
    throw new OcrError(`cannot rasterize PDF: ${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
      transient: false,
    });
  } finally {
    await doc?.destroy().catch(() => undefined);
  }
}

async function openPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // pdfjs transfers the buffer to its worker, so hand it a copy.
  return pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
}

/** The part of a tesseract.js worker that the engine uses. */
export interface TesseractWorkerLike {
  recognize(image: Uint8Array): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
}

export interface TesseractEngineOptions {
  /** Creates a worker. Defaults to tesseract.js with English data. */
  createWorker?: () => Promise<TesseractWorkerLike>;
  /** Renders a PDF to PNG pages. Defaults to rasterizePdf. */
  rasterize?: (bytes: Uint8Array) => Promise<Uint8Array[]>;
  /** Directory holding `eng.traineddata`. Defaults to the OCR_LANG_PATH environment variable. */
  langPath?: string;
  /** Where downloaded language data is cached. Defaults to OCR_CACHE_DIR, else ./data/ocr-cache. */
  cachePath?: string;
  /** How long to wait for the worker to start before failing. Defaults to 60 s. */
  startupTimeoutMs?: number;
}

/**
 * Longest wait for a worker to start. tesseract.js downloads the English model (a few MB) on first
 * use, so this allows for a slow network, but it is bounded: a missing local file or a dead network
 * leaves `createWorker` pending forever, and without this bound every image ingest would hang.
 */
export const DEFAULT_OCR_STARTUP_TIMEOUT_MS = 60_000;

/**
 * Returns the gzip setting for a local language directory. tesseract.js defaults to the compressed
 * `.traineddata.gz` form, while the documented offline file is the uncompressed `.traineddata`.
 * Remote language paths keep tesseract's compressed default.
 */
function localLanguageGzip(langPath: string | undefined): boolean | undefined {
  if (langPath === undefined || /^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(langPath)) return undefined;
  try {
    if (existsSync(join(langPath, 'eng.traineddata'))) return false;
    if (existsSync(join(langPath, 'eng.traineddata.gz'))) return true;
  } catch {
    // Let tesseract produce its normal, useful file/path error.
  }
  return undefined;
}

/** Where downloaded language data is cached. tesseract.js would otherwise write it into the cwd. */
export const DEFAULT_OCR_CACHE_DIR = './data/ocr-cache';

async function createDefaultWorker(langPath: string | undefined, cachePath: string): Promise<TesseractWorkerLike> {
  const { createWorker } = await import('tesseract.js');
  // tesseract.js writes the cache with fs.writeFile, which does not create folders.
  try {
    mkdirSync(cachePath, { recursive: true });
  } catch {
    // Not fatal: the data is then downloaded again on the next start instead of read from the cache.
  }
  // OEM 1 is the LSTM engine. The worker does not log progress. The errorHandler is important:
  // tesseract.js otherwise throws a worker message from an event callback, which can crash Node
  // instead of rejecting createWorker/recognize when the language file is missing or corrupt.
  const gzip = localLanguageGzip(langPath);
  const options = {
    ...(langPath === undefined ? {} : { langPath }),
    ...(gzip === undefined ? {} : { gzip }),
    cachePath,
    errorHandler: (_error: unknown) => undefined,
  };
  const worker = await createWorker('eng', 1, options);
  return worker as unknown as TesseractWorkerLike;
}

export function createTesseractEngine(options: TesseractEngineOptions = {}): OcrEngine {
  const langPath = options.langPath ?? (process.env.OCR_LANG_PATH || undefined);
  const cachePath = options.cachePath ?? (process.env.OCR_CACHE_DIR || DEFAULT_OCR_CACHE_DIR);
  const makeWorker = options.createWorker ?? (() => createDefaultWorker(langPath, cachePath));
  const rasterize = options.rasterize ?? ((b: Uint8Array) => rasterizePdf(b));
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_OCR_STARTUP_TIMEOUT_MS;
  let worker: Promise<TesseractWorkerLike> | null = null;
  // One worker, one job at a time: tesseract.js workers are not meant to be shared concurrently.
  let queue: Promise<unknown> = Promise.resolve();

  // tesseract.js never settles createWorker() when the language file is missing or the download
  // hangs (its internal promise chain swallows the rejection), so a bare await would hang every
  // image ingest forever. This bounds the wait and turns a stuck start into a transient OcrError.
  const startWorker = (): Promise<TesseractWorkerLike> =>
    new Promise<TesseractWorkerLike>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`worker did not start within ${Math.round(startupTimeoutMs / 1000)}s (missing language data or no network?)`));
      }, startupTimeoutMs);
      timer.unref?.();
      makeWorker().then(
        (w) => {
          clearTimeout(timer);
          if (settled) {
            // Started after the timeout: free the orphaned worker instead of leaking it.
            void w.terminate().catch(() => undefined);
            return;
          }
          settled = true;
          resolve(w);
        },
        (e) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        },
      );
    });

  const getWorker = (): Promise<TesseractWorkerLike> => {
    if (worker === null) {
      worker = startWorker().catch((e: unknown) => {
        worker = null; // a failed start can be retried on the next call
        throw new OcrError(`cannot start OCR worker: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      });
    }
    return worker;
  };

  const run = async (input: OcrInput): Promise<string | null> => {
    const images = input.type === 'pdf' ? await rasterize(input.bytes) : [input.bytes];
    const w = await getWorker();
    const parts: string[] = [];
    for (const image of images) {
      try {
        parts.push((await w.recognize(image)).data.text);
      } catch (e) {
        worker = null; // the worker may be dead, so the next call starts a new one
        await w.terminate().catch(() => undefined);
        throw new OcrError(`OCR failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
    }
    const text = normalizeWhitespace(parts.join('\n'));
    return text === '' ? null : text;
  };

  return {
    recognize(input) {
      const job = queue.then(() => run(input));
      queue = job.catch(() => undefined);
      return job;
    },
    async close() {
      const w = worker;
      worker = null;
      if (w) await (await w.catch(() => null))?.terminate().catch(() => undefined);
    },
  };
}

let defaultEngine: OcrEngine | null = null;

/** Shared tesseract.js engine. The worker starts on the first recognize() call. */
export function getDefaultOcrEngine(): OcrEngine {
  if (defaultEngine === null) defaultEngine = createTesseractEngine();
  return defaultEngine;
}
