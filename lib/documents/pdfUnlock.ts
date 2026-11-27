// Browser-only PDF password unlocker. `pdfjs-dist` is dynamically imported only after this module
// confirms it is running in a browser; no password, encrypted PDF bytes, or decrypted PDF bytes can
// enter a route handler. PDF.js decrypts and renders the source locally, then this module writes an
// unencrypted PDF containing those rendered pages. The output is suitable for the vault's subsequent
// AES-GCM encryption, but it intentionally does not preserve editable PDF structure or annotations.

export interface PdfUnlocker {
  unlock(bytes: Uint8Array, password: string): Promise<Uint8Array>;
}

export type PdfUnlockFailure = 'password_required' | 'wrong_password' | 'invalid_pdf' | 'browser_only' | 'unlock_failed';

/** A deliberately secret-free error suitable for an inline upload-form message. */
export class PdfUnlockError extends Error {
  constructor(public readonly code: PdfUnlockFailure) {
    super(
      code === 'password_required'
        ? 'Enter the password for this PDF.'
        : code === 'wrong_password'
          ? 'That PDF password did not unlock the file.'
          : code === 'browser_only'
            ? 'PDF password unlock is available only in a browser.'
            : code === 'invalid_pdf'
              ? 'The PDF could not be read.'
              : 'The PDF could not be unlocked.',
    );
    this.name = 'PdfUnlockError';
  }
}

export interface PdfViewportLike {
  width: number;
  height: number;
}

export interface PdfPageLike {
  getViewport(options: { scale: number }): PdfViewportLike;
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewportLike; background?: string }): { promise: Promise<void> };
}

export interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
}

export interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>;
  destroy?: () => Promise<void>;
}

export interface PdfJsLike {
  getDocument(options: {
    data: Uint8Array;
    password: string;
    disableWorker: boolean;
    disableRange: boolean;
    disableStream: boolean;
    disableAutoFetch: boolean;
    useWorkerFetch: boolean;
    isEvalSupported: boolean;
  }): PdfLoadingTaskLike;
}

export interface RasterizedPdfPage {
  /** Page dimensions in PDF points. */
  pdfWidth: number;
  pdfHeight: number;
  /** Pixel dimensions of `jpeg`. */
  width: number;
  height: number;
  jpeg: Uint8Array;
}

export interface BrowserPdfUnlockerOptions {
  /** Dependency injection keeps unit tests browser-free. Production dynamically loads PDF.js. */
  loadPdfJs?: () => Promise<PdfJsLike>;
  /** Dependency injection keeps unit tests free of Canvas. Production renders with browser Canvas. */
  rasterizePage?: (page: PdfPageLike) => Promise<RasterizedPdfPage>;
  /** Tests can opt into the otherwise browser-only implementation. */
  isBrowser?: () => boolean;
}

const PDF_HEADER = join([new TextEncoder().encode('%PDF-1.7\n%'), Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x0a)]);
const encoder = new TextEncoder();
const MAX_PDF_PAGES = 100;
const RENDER_SCALE = 1.5;
const MAX_RENDER_PIXELS = 16_777_216;

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function hasPdfHeader(value: Uint8Array): boolean {
  return value.length >= 5 && value[0] === 0x25 && value[1] === 0x50 && value[2] === 0x44 && value[3] === 0x46 && value[4] === 0x2d;
}

/** PDF encryption dictionaries always expose `/Encrypt` in an uncompressed trailer or xref dictionary. */
export function isPasswordProtectedPdf(value: Uint8Array): boolean {
  if (!hasPdfHeader(value)) return false;
  let text = '';
  // ASCII PDF names survive this conversion; chunks avoid a giant argument list or string conversion.
  for (let offset = 0; offset < value.length; offset += 0x8000) {
    text += String.fromCharCode(...value.subarray(offset, Math.min(value.length, offset + 0x8000)));
  }
  return /\/Encrypt\b/.test(text);
}

function isPasswordException(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'PasswordException';
}

function isInvalidPdfException(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'InvalidPDFException';
}

async function loadBrowserPdfJs(): Promise<PdfJsLike> {
  // This import is intentionally inside the browser-only path. `pdfjs-dist` never reaches server
  // route bundles, and we supply `data`, never a URL, so PDF.js has no document network request.
  return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJsLike;
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (blob === null) {
          reject(new PdfUnlockError('unlock_failed'));
          return;
        }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      'image/jpeg',
      0.92,
    );
  });
}

/** Renders one decrypted PDF page to an in-memory JPEG. Never makes a network request. */
export async function rasterizePdfPageInBrowser(page: PdfPageLike): Promise<RasterizedPdfPage> {
  if (typeof document === 'undefined') throw new PdfUnlockError('browser_only');
  const pageViewport = page.getViewport({ scale: 1 });
  const renderViewport = page.getViewport({ scale: RENDER_SCALE });
  const width = Math.ceil(renderViewport.width);
  const height = Math.ceil(renderViewport.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width * height > MAX_RENDER_PIXELS) {
    throw new PdfUnlockError('unlock_failed');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (context === null) throw new PdfUnlockError('browser_only');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  await page.render({ canvasContext: context, viewport: renderViewport, background: '#ffffff' }).promise;
  return { pdfWidth: pageViewport.width, pdfHeight: pageViewport.height, width, height, jpeg: await canvasToJpeg(canvas) };
}

/** Writes a compact, unencrypted PDF from browser-rendered JPEG pages. */
export function createUnencryptedPdf(pages: readonly RasterizedPdfPage[]): Uint8Array {
  if (pages.length === 0) throw new PdfUnlockError('invalid_pdf');
  const objectCount = 2 + pages.length * 3;
  const objectBodies: Uint8Array[] = [];
  const pageRefs = pages.map((_, index) => `${3 + index * 3} 0 R`).join(' ');
  objectBodies.push(bytes('<< /Type /Catalog /Pages 2 0 R >>'));
  objectBodies.push(bytes(`<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`));

  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (!Number.isFinite(page.pdfWidth) || !Number.isFinite(page.pdfHeight) || page.pdfWidth <= 0 || page.pdfHeight <= 0 || page.width < 1 || page.height < 1 || page.jpeg.length < 4) {
      throw new PdfUnlockError('invalid_pdf');
    }
    const pageObject = 3 + index * 3;
    const contentObject = pageObject + 1;
    const imageObject = pageObject + 2;
    const imageName = `Im${index + 1}`;
    const content = bytes(`q\n${page.pdfWidth} 0 0 ${page.pdfHeight} 0 0 cm\n/${imageName} Do\nQ\n`);
    objectBodies.push(
      bytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.pdfWidth} ${page.pdfHeight}] /Resources << /XObject << /${imageName} ${imageObject} 0 R >> >> /Contents ${contentObject} 0 R >>`,
      ),
      join([bytes(`<< /Length ${content.length} >>\nstream\n`), content, bytes('endstream')]),
      join([
        bytes(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`),
        page.jpeg,
        bytes('\nendstream'),
      ]),
    );
  }

  const parts: Uint8Array[] = [PDF_HEADER];
  const offsets: number[] = [];
  let offset = PDF_HEADER.length;
  objectBodies.forEach((body, index) => {
    const object = join([bytes(`${index + 1} 0 obj\n`), body, bytes('\nendobj\n')]);
    offsets.push(offset);
    parts.push(object);
    offset += object.length;
  });
  const xrefOffset = offset;
  const xref = bytes(
    `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n${offsets.map((entry) => `${String(entry).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  return join([...parts, xref]);
}

/**
 * Concrete client-side PDF password unlocker. An ordinary PDF is returned byte-for-byte (as a new
 * Uint8Array). A password-protected PDF is parsed and decrypted in browser memory, rasterized, and
 * emitted as an unencrypted PDF before the caller encrypts that output with the vault DEK.
 */
export function createBrowserPdfUnlocker(options: BrowserPdfUnlockerOptions = {}): PdfUnlocker {
  const loadPdfJs = options.loadPdfJs ?? loadBrowserPdfJs;
  const rasterizePage = options.rasterizePage ?? rasterizePdfPageInBrowser;
  const isBrowser = options.isBrowser ?? (() => typeof window !== 'undefined' && typeof document !== 'undefined');

  return {
    async unlock(value: Uint8Array, password: string): Promise<Uint8Array> {
      if (!isBrowser()) throw new PdfUnlockError('browser_only');
      if (!hasPdfHeader(value)) throw new PdfUnlockError('invalid_pdf');
      // Most documents are not password-protected. Do not parse, rewrite, or touch their bytes.
      if (!isPasswordProtectedPdf(value)) return value.slice();
      if (password.length === 0) throw new PdfUnlockError('password_required');

      let task: PdfLoadingTaskLike | undefined;
      try {
        const pdfjs = await loadPdfJs();
        task = pdfjs.getDocument({
          // A copy lets PDF.js take ownership of its data without detaching the caller's bytes.
          data: value.slice(),
          password,
          disableWorker: true,
          disableRange: true,
          disableStream: true,
          disableAutoFetch: true,
          useWorkerFetch: false,
          isEvalSupported: false,
        });
        const documentProxy = await task.promise;
        if (!Number.isInteger(documentProxy.numPages) || documentProxy.numPages < 1 || documentProxy.numPages > MAX_PDF_PAGES) {
          throw new PdfUnlockError('invalid_pdf');
        }
        const pages: RasterizedPdfPage[] = [];
        for (let pageNumber = 1; pageNumber <= documentProxy.numPages; pageNumber++) {
          pages.push(await rasterizePage(await documentProxy.getPage(pageNumber)));
        }
        return createUnencryptedPdf(pages);
      } catch (error) {
        if (error instanceof PdfUnlockError) throw error;
        if (isPasswordException(error)) throw new PdfUnlockError('wrong_password');
        if (isInvalidPdfException(error)) throw new PdfUnlockError('invalid_pdf');
        throw new PdfUnlockError('unlock_failed');
      } finally {
        if (task?.destroy !== undefined) await task.destroy().catch(() => undefined);
      }
    },
  };
}

/** Compatibility seam for a caller that supplies its own browser-only unlock function. */
export function createPdfUnlocker(unlock: PdfUnlocker['unlock']): PdfUnlocker {
  return { unlock };
}
