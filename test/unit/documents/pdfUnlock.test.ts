import { describe, expect, it, vi } from 'vitest';
import {
  PdfUnlockError,
  createBrowserPdfUnlocker,
  isPasswordProtectedPdf,
  type PdfJsLike,
  type PdfPageLike,
  type RasterizedPdfPage,
} from '@/lib/documents/pdfUnlock';

const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
const UNLOCKED_PDF = encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const ENCRYPTED_PDF = encode('%PDF-1.7\n1 0 obj\n<< /Encrypt 9 0 R >>\nendobj\n%%EOF\n');
const PASSWORD = 'browser-only PDF secret';

const page: PdfPageLike = {
  getViewport: () => ({ width: 612, height: 792 }),
  render: () => ({ promise: Promise.resolve() }),
};
const rasterizedPage: RasterizedPdfPage = {
  pdfWidth: 612,
  pdfHeight: 792,
  width: 2,
  height: 2,
  jpeg: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9),
};

function pdfJs(doc: { numPages: number; getPage: (pageNumber: number) => Promise<PdfPageLike> }, destroy = vi.fn(async () => undefined)): PdfJsLike {
  return { getDocument: () => ({ promise: Promise.resolve(doc), destroy }) };
}

describe('browser PDF password unlocker', () => {
  it('passes through a PDF without /Encrypt byte-for-byte and does not load PDF.js', async () => {
    const loadPdfJs = vi.fn(async () => {
      throw new Error('PDF.js must not load for an unlocked PDF');
    });
    const unlocker = createBrowserPdfUnlocker({ loadPdfJs, isBrowser: () => true });

    const output = await unlocker.unlock(UNLOCKED_PDF, PASSWORD);

    expect(output).toEqual(UNLOCKED_PDF);
    expect(output).not.toBe(UNLOCKED_PDF);
    expect(loadPdfJs).not.toHaveBeenCalled();
    expect(isPasswordProtectedPdf(UNLOCKED_PDF)).toBe(false);
  });

  it('decrypts a password-protected PDF in browser memory and emits an unencrypted PDF', async () => {
    const destroy = vi.fn(async () => undefined);
    const getDocument = vi.fn((_options: Parameters<PdfJsLike['getDocument']>[0]) => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => page }), destroy }));
    const loadPdfJs = vi.fn(async () => ({ getDocument }));
    const rasterizePage = vi.fn(async () => rasterizedPage);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const unlocker = createBrowserPdfUnlocker({ loadPdfJs, rasterizePage, isBrowser: () => true });
      const output = await unlocker.unlock(ENCRYPTED_PDF, PASSWORD);

      expect(isPasswordProtectedPdf(ENCRYPTED_PDF)).toBe(true);
      expect(loadPdfJs).toHaveBeenCalledOnce();
      expect(getDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          password: PASSWORD,
          disableWorker: true,
          disableRange: true,
          disableStream: true,
          disableAutoFetch: true,
          useWorkerFetch: false,
          isEvalSupported: false,
        }),
      );
      const [options] = getDocument.mock.calls[0];
      expect(options).not.toHaveProperty('url');
      expect(options.data).toEqual(ENCRYPTED_PDF);
      expect(options.data).not.toBe(ENCRYPTED_PDF);
      expect(rasterizePage).toHaveBeenCalledWith(page);
      expect(destroy).toHaveBeenCalledOnce();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(new TextDecoder().decode(output)).toContain('%PDF-1.7');
      expect(new TextDecoder().decode(output)).toContain('/DCTDecode');
      expect(new TextDecoder().decode(output)).not.toContain('/Encrypt');
      // The supplied password only reaches the in-memory PDF.js call, never a request or output.
      expect(new TextDecoder().decode(output)).not.toContain(PASSWORD);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('maps a PDF.js password failure to a clear, secret-free wrong-password error', async () => {
    const destroy = vi.fn(async () => undefined);
    const unlocker = createBrowserPdfUnlocker({
      loadPdfJs: async () => ({ getDocument: () => ({ promise: Promise.reject({ name: 'PasswordException' }), destroy }) }),
      isBrowser: () => true,
    });

    await expect(unlocker.unlock(ENCRYPTED_PDF, 'incorrect password')).rejects.toMatchObject({
      name: 'PdfUnlockError',
      code: 'wrong_password',
      message: 'That PDF password did not unlock the file.',
    });
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('never attempts network or server transport for a PDF password', async () => {
    const source = await import('@/lib/documents/pdfUnlock').then(() => import('node:fs').then((fs) => fs.readFileSync('lib/documents/pdfUnlock.ts', 'utf8')));
    expect(source).toContain("import('pdfjs-dist/legacy/build/pdf.mjs')");
    expect(source).toContain('data: value.slice()');
    expect(source).toContain('useWorkerFetch: false');
    expect(source).not.toMatch(/fetch\(|XMLHttpRequest|\/api\/documents/);
    expect(new PdfUnlockError('wrong_password').message).not.toContain(PASSWORD);
  });
});
