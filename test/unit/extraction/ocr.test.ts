import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTesseractEngine, OcrError, rasterizePdf, type TesseractWorkerLike } from '@/lib/extraction/ocr';
import { buildPdf } from '../../helpers/pdf';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function fakeWorker(texts: string[] | ((image: Uint8Array) => string)) {
  const state = { recognized: [] as Uint8Array[], terminated: 0, active: 0, maxActive: 0, created: 0 };
  let i = 0;
  const make = async (): Promise<TesseractWorkerLike> => {
    state.created++;
    return {
      async recognize(image) {
        state.active++;
        state.maxActive = Math.max(state.maxActive, state.active);
        await new Promise((r) => setTimeout(r, 1));
        state.active--;
        state.recognized.push(image);
        return { data: { text: typeof texts === 'function' ? texts(image) : texts[i++ % texts.length] } };
      },
      async terminate() {
        state.terminated++;
      },
    };
  };
  return { state, make };
}

describe('createTesseractEngine', () => {
  it('recognizes an image and returns normalized text', async () => {
    const w = fakeWorker(['  Shop \r\n\r\n\r\nTotal   $5.00  ']);
    const engine = createTesseractEngine({ createWorker: w.make });
    expect(await engine.recognize({ bytes: PNG, type: 'png' })).toBe('Shop\n\nTotal $5.00');
    expect(w.state.recognized).toEqual([PNG]);
  });

  it('returns null when nothing readable comes back', async () => {
    const engine = createTesseractEngine({ createWorker: fakeWorker([' \n ']).make });
    expect(await engine.recognize({ bytes: PNG, type: 'jpeg' })).toBeNull();
  });

  it('rasterizes a PDF and joins the text of every page', async () => {
    const w = fakeWorker(['page one', 'page two']);
    const pages = [Uint8Array.from([1]), Uint8Array.from([2])];
    const engine = createTesseractEngine({ createWorker: w.make, rasterize: async () => pages });
    expect(await engine.recognize({ bytes: Uint8Array.from([0x25]), type: 'pdf' })).toBe('page one\npage two');
    expect(w.state.recognized).toEqual(pages);
  });

  it('starts the worker lazily, once, and runs jobs one at a time', async () => {
    const w = fakeWorker(['x']);
    const engine = createTesseractEngine({ createWorker: w.make });
    expect(w.state.created).toBe(0);
    await Promise.all([1, 2, 3].map(() => engine.recognize({ bytes: PNG, type: 'png' })));
    expect(w.state.created).toBe(1);
    expect(w.state.maxActive).toBe(1);
  });

  it('wraps a recognize failure, terminates the worker, and starts a new one next time', async () => {
    let fail = true;
    const w = fakeWorker(() => {
      if (fail) throw new Error('worker crashed');
      return 'ok';
    });
    const engine = createTesseractEngine({ createWorker: w.make });
    await expect(engine.recognize({ bytes: PNG, type: 'png' })).rejects.toBeInstanceOf(OcrError);
    expect(w.state.terminated).toBe(1);
    fail = false;
    expect(await engine.recognize({ bytes: PNG, type: 'png' })).toBe('ok');
    expect(w.state.created).toBe(2);
  });

  it('reports a worker that cannot start, and can retry', async () => {
    let attempts = 0;
    const engine = createTesseractEngine({
      createWorker: async () => {
        attempts++;
        if (attempts === 1) throw new Error('no language data');
        return fakeWorker(['fine']).make();
      },
    });
    await expect(engine.recognize({ bytes: PNG, type: 'png' })).rejects.toThrow(/cannot start OCR worker: no language data/);
    expect(await engine.recognize({ bytes: PNG, type: 'png' })).toBe('fine');
  });

  it('times out a worker that never starts, instead of hanging, and recovers afterwards', async () => {
    // tesseract.js leaves createWorker() pending when the language file is missing or the download
    // stalls, which would otherwise hang every image ingest. The engine bounds the wait.
    let hang = true;
    let started = 0;
    const engine = createTesseractEngine({
      startupTimeoutMs: 40,
      createWorker: () => {
        started++;
        return hang ? new Promise<TesseractWorkerLike>(() => {}) : fakeWorker(['later']).make();
      },
    });
    await expect(engine.recognize({ bytes: PNG, type: 'png' })).rejects.toThrow(/cannot start OCR worker[\s\S]*did not start within/);
    hang = false;
    expect(await engine.recognize({ bytes: PNG, type: 'png' })).toBe('later');
    expect(started).toBe(2);
  });

  it('terminates a worker that starts after the startup timeout, so it is not leaked', async () => {
    let release!: (w: TesseractWorkerLike) => void;
    const w = fakeWorker(['late']);
    const engine = createTesseractEngine({
      startupTimeoutMs: 20,
      createWorker: () => new Promise<TesseractWorkerLike>((resolve) => { release = resolve; }),
    });
    const rejected = expect(engine.recognize({ bytes: PNG, type: 'png' })).rejects.toThrow(/did not start within/);
    await rejected;
    const worker = await w.make();
    release(worker);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.state.terminated).toBe(1);
  });

  it('close() terminates the worker', async () => {
    const w = fakeWorker(['x']);
    const engine = createTesseractEngine({ createWorker: w.make });
    await engine.recognize({ bytes: PNG, type: 'png' });
    await engine.close?.();
    expect(w.state.terminated).toBe(1);
  });
});

describe('the default tesseract.js worker options', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'pt-ocr-opts-'));
  });
  afterEach(() => {
    vi.doUnmock('tesseract.js');
    vi.resetModules();
    rmSync(root, { recursive: true, force: true });
  });

  /** Loads lib/extraction/ocr with tesseract.js replaced, and records what createWorker receives. */
  async function engineWithMockedTesseract(options: { langPath?: string; cachePath?: string }) {
    const calls: Record<string, unknown>[] = [];
    vi.resetModules();
    vi.doMock('tesseract.js', () => ({
      createWorker: async (_lang: string, _oem: number, opts: Record<string, unknown>) => {
        calls.push(opts);
        return { recognize: async () => ({ data: { text: 'mocked' } }), terminate: async () => undefined };
      },
    }));
    const ocr = await import('@/lib/extraction/ocr');
    const engine = ocr.createTesseractEngine(options);
    expect(await engine.recognize({ bytes: PNG, type: 'png' })).toBe('mocked');
    return calls[0];
  }

  it('passes an errorHandler, so a worker failure rejects instead of crashing the process', async () => {
    const opts = await engineWithMockedTesseract({ cachePath: path.join(root, 'cache') });
    expect(typeof opts.errorHandler).toBe('function');
  });

  it('caches downloads in the cache folder, creating it, never in the working directory', async () => {
    const cachePath = path.join(root, 'nested', 'cache');
    const opts = await engineWithMockedTesseract({ cachePath });
    expect(opts.cachePath).toBe(cachePath);
    expect(existsSync(cachePath)).toBe(true);
    expect(opts).not.toHaveProperty('langPath');
  });

  it('reads an uncompressed eng.traineddata from a local langPath, and a .gz one compressed', async () => {
    const plain = path.join(root, 'plain');
    mkdirSync(plain);
    writeFileSync(path.join(plain, 'eng.traineddata'), '');
    expect(await engineWithMockedTesseract({ langPath: plain, cachePath: path.join(root, 'c1') })).toMatchObject({ langPath: plain, gzip: false });

    const gz = path.join(root, 'gz');
    mkdirSync(gz);
    writeFileSync(path.join(gz, 'eng.traineddata.gz'), '');
    expect(await engineWithMockedTesseract({ langPath: gz, cachePath: path.join(root, 'c2') })).toMatchObject({ langPath: gz, gzip: true });
  });

  it("keeps tesseract's default for a remote or empty langPath", async () => {
    for (const langPath of ['https://cdn.example.test/tessdata', path.join(root, 'missing')]) {
      const opts = await engineWithMockedTesseract({ langPath, cachePath: path.join(root, 'c') });
      expect(opts.langPath).toBe(langPath);
      expect(opts, langPath).not.toHaveProperty('gzip');
    }
  });
});

describe('rasterizePdf', () => {
  it('renders each page to a PNG', async () => {
    const pages = await rasterizePdf(buildPdf(['Total $5.00']));
    expect(pages).toHaveLength(1);
    expect(Array.from(pages[0].subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('wraps a PDF that cannot be read', async () => {
    await expect(rasterizePdf(new TextEncoder().encode('%PDF-1.4 garbage'))).rejects.toBeInstanceOf(OcrError);
  });
});
