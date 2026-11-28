// public/bg-sky.jpg is the whole browser window: a frame, an address bar and a blank pane over a sky.
// The page is laid out inside that pane and draws no window of its own. These tests pin that
// contract: the picture is the only background, the stylesheet knows the picture's real size, the
// pane lies on the picture, and no second browser window is rendered or styled anywhere.
// Where the pane lands at each viewport size needs a browser: scripts/audit/browser-audit.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RootLayout from '@/app/layout';
import { BACKGROUND_PANE_CSS_VARIABLES, BACKGROUND_PANE_LAYOUT } from '@/lib/ui/paneLayout';

const root = process.cwd();
const css = fs.readFileSync(path.join(root, 'app', 'globals.css'), 'utf8');

/** A unitless number custom property declared on :root, such as `--bg-w: 1586;`. */
function token(name: string): number {
  const match = new RegExp(`${name}:\\s*(\\d+)\\s*;`).exec(css);
  if (match === null) throw new Error(`app/globals.css declares no ${name}`);
  return Number(match[1]);
}

/** Width and height from the JPEG's start-of-frame segment. */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) throw new Error(`not a JPEG marker at byte ${i}`);
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  throw new Error('no start-of-frame segment');
}

/** The declarations of the first rule whose selector is exactly `selector` and that has `needle`. */
function ruleWith(selector: string, needle: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const match of css.matchAll(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g'))) {
    if (match[1].includes(needle)) return match[1];
  }
  throw new Error(`no ${selector} rule with ${needle}`);
}

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(?:tsx?|css)$/.test(f))
    .map((f) => path.join(dir, f));
}

describe('the sky picture is the page background', () => {
  const body = ruleWith('body', 'background-image');

  it('is painted once, covering the viewport from the top centre, with nothing behind or over it', () => {
    expect(body).toMatch(/background-image:\s*url\(['"]?\/bg-sky\.jpg['"]?\)/);
    expect(body).toMatch(/background-size:\s*cover/);
    expect(body).toMatch(/background-position:\s*center top/);
    expect(body).toMatch(/background-repeat:\s*no-repeat/);
    expect(body.match(/url\(/g)).toHaveLength(1);
    expect(body).not.toContain('gradient');
    expect(css).not.toMatch(/body::?before/);
    expect(css).not.toMatch(/--pt-sky-(?:ramp|dim|vignette|zenith|photo)/);
    expect(css).not.toContain('--pt-backdrop-blur');
  });

  it('is served by the file the stylesheet names, as a JPEG', () => {
    const bytes = fs.readFileSync(path.join(root, 'public', 'bg-sky.jpg'));
    expect(() => jpegSize(bytes)).not.toThrow();
  });

  it('is the size the stylesheet says it is, so the pane sums use the right numbers', () => {
    const size = jpegSize(fs.readFileSync(path.join(root, 'public', 'bg-sky.jpg')));
    expect({ width: token('--bg-w'), height: token('--bg-h') }).toEqual(size);
  });
});

describe('the pane lies on the picture', () => {
  const [w, h, x0, x1, y0, y1] = ['--bg-w', '--bg-h', '--pane-x0', '--pane-x1', '--pane-y0', '--pane-y1'].map(token);

  it('is a non-empty box inside the picture, with the title strip and address bar above it', () => {
    expect(x0).toBeGreaterThan(0);
    expect(x1).toBeGreaterThan(x0);
    expect(x1).toBeLessThan(w);
    // The strip and address bar take up the top of the window, so the pane starts well below the top.
    expect(y0).toBeGreaterThan(100);
    expect(y1).toBeGreaterThan(y0);
    expect(y1).toBeLessThan(h);
  });

  it('leaves a protected bottom inset above the picture border and adds scroll-content breathing room', () => {
    expect(BACKGROUND_PANE_LAYOUT.paneBottom).toBe(912);
    expect(BACKGROUND_PANE_LAYOUT.bottomInset).toBe(13);
    expect(token('--pane-y1')).toBe(BACKGROUND_PANE_LAYOUT.paneBottom);
    expect(token('--pane-y1')).toBeLessThan(925);
    expect(BACKGROUND_PANE_CSS_VARIABLES['--pane-y1']).toBe(String(token('--pane-y1')));
    const html = renderToString(createElement(RootLayout, { children: createElement('main', { id: 'page' }, 'content') }));
    expect(html).toContain('class="pane-scroll pb-6"');
  });

  it('is a fixed box that scrolls its page inside it and contains the drawer', () => {
    const frame = ruleWith('.pane-frame', 'position: fixed');
    expect(frame).toContain('contain: layout');
    expect(frame).toContain('overflow: hidden');
    const scroll = ruleWith('.pane-scroll', 'overflow-y');
    expect(scroll).toContain('overflow-y: auto');
    expect(scroll).toContain('height: 100%');
    // The page itself must not scroll, only the pane.
    expect(ruleWith('body', 'overflow')).toContain('overflow: hidden');
  });
});

describe('no second browser window is drawn over the picture', () => {
  it('has no browser-window component or styles left', () => {
    expect(fs.existsSync(path.join(root, 'components', 'BrowserWindow.tsx'))).toBe(false);
    const leftovers = [...sourceFiles('app'), ...sourceFiles('components')].filter((f) => /\bbw-[a-z]/.test(fs.readFileSync(path.join(root, f), 'utf8')));
    expect(leftovers).toEqual([]);
  });

  it('renders the page inside one pane, with no tab, toolbar or address bar of its own', () => {
    const html = renderToString(createElement(RootLayout, { children: createElement('main', { id: 'page' }, 'content') }));
    expect(html.match(/class="pane-frame"/g)).toHaveLength(1);
    expect(html.match(/class="pane-scroll(?:\s[^\"]*)?"/g)).toHaveLength(1);
    expect(html.indexOf('class="pane-frame"')).toBeLessThan(html.indexOf('class="pane-scroll'));
    expect(html.indexOf('class="pane-scroll')).toBeLessThan(html.indexOf('id="page"'));
    expect(html).not.toMatch(/role="toolbar"|papertrail-address|KeepSafe Vault|\bbw-[a-z]/);
    expect(html).toMatch(/<body>/);
  });
});
