#!/usr/bin/env node
// Interactive browser audit of PaperTrail with Playwright, acting as a real user: it clicks, types,
// presses Escape, and watches the console and network for errors. It covers what the HTTP audit
// (scripts/audit/http-audit.mjs) cannot: client navigation, the drawer open/close interactions,
// live refresh after an action, and a clean browser console.
//
//   npm run build                 # in this folder, so there is something to serve
//   npx playwright install chromium
//   npm run audit:browser
//
// It starts its own production server with a temporary vault (scripts/audit/server.mjs), so your
// vault is never touched. With no Playwright or browser installed it prints how to get them and
// exits 0, so it never fails a pipeline for a missing optional tool; pass --require to force failure.
import path from 'node:path';
import process from 'node:process';
import { REPO_ROOT, startIsolatedServer } from './server.mjs';
import { simulatedEmail } from './fixtures.mjs';

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const projectDir = path.resolve(argValue('--project') ?? REPO_ROOT);
const required = process.argv.includes('--require');

async function loadChromium() {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    try {
      ({ chromium } = await import('@playwright/test'));
    } catch {
      return { skip: 'Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium' };
    }
  }
  try {
    return { browser: await chromium.launch() };
  } catch (bundled) {
    // No Playwright-downloaded Chromium: use an installed Google Chrome instead.
    try {
      return { browser: await chromium.launch({ channel: 'chrome' }) };
    } catch {
      return { skip: `Chromium could not launch (${bundled instanceof Error ? bundled.message.split('\n')[0] : bundled}). Run: npx playwright install chromium` };
    }
  }
}

const loaded = await loadChromium();
if (loaded.skip) {
  console.log(`SKIP browser audit: ${loaded.skip}`);
  process.exit(required ? 1 : 0);
}
const browser = loaded.browser;

const results = [];
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const server = await startIsolatedServer({ projectDir });
const base = server.url;

// Console and failed-network messages seen since the last reset, so each check can assert its own.
const consoleErrors = [];
const networkErrors = [];
let page;

async function freshPage() {
  if (page) await page.close();
  page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore the browser's own console error for the 404 page we intentionally visit.
      if (!text.includes('404 (Not Found)')) consoleErrors.push(text);
    }
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => {
    // Ignore RSC prefetch requests that Next cancels in-flight when Playwright navigates away
    // (ERR_ABORTED on _rsc routes).
    const url = request.url();
    if (url.includes('_rsc=') && request.failure()?.errorText === 'net::ERR_ABORTED') return;
    networkErrors.push(`${request.method()} ${url} ${request.failure()?.errorText ?? ''}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) networkErrors.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', (request) => {
    // Only the server talks to Gemini. A browser request to Google would mean a key or a call leaked into the client.
    if (new URL(request.url()).hostname === 'generativelanguage.googleapis.com') networkErrors.push(`the browser called Gemini directly: ${request.method()} ${request.url()}`);
  });
}

const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 } });
await freshPage();

async function check(name, fn) {
  const started = Date.now();
  consoleErrors.length = 0;
  networkErrors.length = 0;
  try {
    const detail = await fn();
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
    assert(networkErrors.length === 0, `network errors: ${networkErrors.join(' | ')}`);
    results.push({ name, ok: true, detail: detail ?? '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  }
}

// public/bg-sky.jpg is the whole browser window; nothing may be drawn over it as a second one.
const OLD_CHROME = '[class*="bw-"], #papertrail-address, [role="toolbar"]';
// The dashboard's live message region belongs to the Ask Gemini chat card. It posts to /api/chat. The
// audit server has no GEMINI_API_KEY, so the vault writes the answer and the card renders its receipt citations.
const chatSection = () => page.locator('section[aria-labelledby="chat-title"]');
const chatAnswer = () => chatSection().locator('[aria-live="polite"]');
/** Types a question into the chat card, sends it, and returns the POST /api/chat response it triggered. */
const askChat = async (question) => {
  const chat = chatSection();
  await chat.getByPlaceholder(/Ask|Message|question/i).fill(question);
  const sent = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/chat' && r.request().method() === 'POST');
  await chat.getByRole('button', { name: 'Send question' }).click();
  const response = await sent;
  return { status: response.status(), body: await response.json() };
};
const firstCardId = async () => {
  await page.goto('/', { waitUntil: 'networkidle' });
  return page.locator('[data-receipt-id]').first().getAttribute('data-receipt-id');
};
const inViewport = (locator) =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight && r.height > 0;
  });

try {
  await check('The dashboard loads inside the pane of the sky picture, on the exact pixels, with no console or network errors', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    for (const sel of ['.pane-frame', '.pane-scroll']) assert(await page.locator(sel).count() === 1, `missing ${sel}`);
    assert(await page.locator(OLD_CHROME).count() === 0, 'a second browser window is still drawn over the picture');
    const cards = await page.locator('[data-receipt-id]').count();
    assert(cards >= 1, 'no receipt cards');
    const bg = await page.evaluate(() => {
      const s = getComputedStyle(document.body);
      return { image: s.backgroundImage, size: s.backgroundSize, position: s.backgroundPosition, repeat: s.backgroundRepeat };
    });
    assert(bg.image.includes('/bg-sky.jpg') && !bg.image.includes('gradient'), `body background image: ${bg.image}`);
    assert(bg.size === 'cover' && bg.position === '50% 0%' && bg.repeat === 'no-repeat', `body background: ${JSON.stringify(bg)}`);

    // The pane must sit on the picture's blank pane, below its address bar, at every viewport shape.
    // Expected values come from `background-size: cover` and `center top`, not from the stylesheet's own sums.
    const picture = await page.evaluate(async () => {
      const img = new Image();
      img.src = '/bg-sky.jpg';
      await img.decode();
      const root = getComputedStyle(document.documentElement);
      const n = (name) => Number(root.getPropertyValue(name));
      return { w: img.naturalWidth, h: img.naturalHeight, declared: { w: n('--bg-w'), h: n('--bg-h') }, pane: { x0: n('--pane-x0'), x1: n('--pane-x1'), y0: n('--pane-y0'), y1: n('--pane-y1') } };
    });
    assert(picture.declared.w === picture.w && picture.declared.h === picture.h, `the stylesheet says the picture is ${picture.declared.w}x${picture.declared.h}, but it is ${picture.w}x${picture.h}: measure the pane again`);
    const shapes = [[1440, 900], [1920, 1080], [1024, 768], [1280, 720], [768, 1024], [390, 844]];
    const worst = [];
    try {
      for (const [vw, vh] of shapes) {
        await page.setViewportSize({ width: vw, height: vh });
        const box = await page.locator('.pane-frame').boundingBox();
        const scale = Math.max(vw / picture.w, vh / picture.h);
        const x = (vw - picture.w * scale) / 2;
        const expected = {
          left: Math.max(0, x + picture.pane.x0 * scale),
          top: picture.pane.y0 * scale,
          right: Math.min(vw, x + picture.pane.x1 * scale),
          bottom: Math.min(vh, picture.pane.y1 * scale),
        };
        const got = { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
        const off = Math.max(...Object.keys(expected).map((k) => Math.abs(got[k] - expected[k])));
        assert(off <= 1, `at ${vw}x${vh} the pane is ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
        assert(got.left >= 0 && got.right <= vw + 0.5 && got.bottom <= vh + 0.5, `at ${vw}x${vh} the pane leaves the viewport`);
        worst.push(off);
      }
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    return `${cards} receipt cards; picture painted once, pane within ${Math.max(...worst).toFixed(2)}px of the blank pane at ${shapes.length} viewport shapes`;
  });

  await check('Clicking a receipt card opens the drawer without a reload', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const naved = page.waitForFunction(() => location.search.includes('receipt='));
    const id = await page.locator('[data-receipt-id]').first().getAttribute('data-receipt-id');
    await page.locator(`[data-receipt-id="${id}"]`).click();
    await naved;
    await page.locator('aside.ogui-sheet').waitFor({ state: 'visible' });
    assert(page.url().includes(`receipt=${id}`), `url: ${page.url()}`);
    assert(await page.locator('aside.ogui-sheet').getByText(`papertrail://vault/receipts/${id}`).count() === 1, 'the drawer does not show the receipt location');
    assert(await page.locator('aside.ogui-sheet h2, aside.ogui-sheet h3').count() > 0, 'the drawer has no heading');
    return `opened receipt #${id} in the drawer`;
  });

  await check('The page scrolls inside the pane and not the document; a drawer opened after scrolling is fully visible', async () => {
    await page.setViewportSize({ width: 1280, height: 640 });
    try {
      await page.goto('/', { waitUntil: 'networkidle' });
      const docScrolls = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
      assert(!docScrolls, 'the document scrolls: only the pane should');
      const pane = page.locator('.pane-scroll');
      const scrollable = await pane.evaluate((el) => el.scrollHeight > el.clientHeight);
      if (!scrollable) return 'the dashboard fits in the pane at 1280x640, so there is nothing to scroll';
      await pane.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      const card = page.locator('[data-receipt-id]').last();
      await card.scrollIntoViewIfNeeded();
      await card.click();
      const sheet = page.locator('aside.ogui-sheet');
      await sheet.waitFor({ state: 'visible' });
      const heading = sheet.locator('h2').first();
      assert(await inViewport(heading), 'the drawer title is outside the viewport');
      assert(await inViewport(sheet.getByRole('link', { name: 'Close receipt details' })), 'the close button is outside the viewport');
      const box = await sheet.boundingBox();
      const win = await page.locator('.pane-frame').boundingBox();
      assert(box && win && Math.abs(box.y - win.y) <= 2 && box.y + box.height <= win.y + win.height + 2, 'the drawer does not span exactly the pane');
      return 'pane scrolls, the document does not; the drawer covers the visible pane';
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  });

  await check('Keyboard focus stays in the open drawer, and Escape closes it', async () => {
    const id = await firstCardId();
    await page.goto(`/?receipt=${id}`, { waitUntil: 'networkidle' });
    const sheet = page.locator('aside.ogui-sheet');
    await sheet.waitFor({ state: 'visible' });
    assert(await page.evaluate(() => document.activeElement?.closest('aside') !== null), 'focus did not move into the drawer');
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const inBackground = await page.evaluate(() => document.activeElement?.closest('[inert]') !== null);
      assert(!inBackground, `Tab ${i + 1} reached the dashboard behind the drawer`);
    }
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert(!page.url().includes('receipt='), `url after Escape: ${page.url()}`);
    return 'Tab never reached the inert dashboard; Escape returned to it';
  });

  await check('Clicking the backdrop closes the drawer', async () => {
    const id = await firstCardId();
    await page.goto(`/?receipt=${id}`, { waitUntil: 'networkidle' });
    await page.locator('aside.ogui-sheet').waitFor({ state: 'visible' });
    await page.locator('a[aria-label="Close receipt details"][tabindex="-1"]').click({ position: { x: 20, y: 20 } });
    await page.locator('aside.ogui-sheet').waitFor({ state: 'detached' });
    assert(!(await page.url()).includes('receipt='), `url after backdrop click: ${await page.url()}`);
    return 'the backdrop closed the drawer';
  });

  await check('Simulate email adds a receipt and live refresh shows it with countdown badges', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Devices & sync/i }).click();
    const devices = page.getByRole('dialog', { name: /Devices & sync/i });
    await devices.waitFor({ state: 'visible' });
    const before = await page.locator('[data-receipt-id]').count();
    await devices.getByRole('button', { name: 'Simulate email receipt' }).click();
    await page.waitForFunction((n) => document.querySelectorAll('[data-receipt-id]').length > n, before, { timeout: 15_000 });
    const link = page.locator('a:has-text("View receipt")');
    await link.waitFor({ state: 'visible' });
    const newId = (await link.getAttribute('href'))?.match(/receipt=(\d+)/)?.[1];
    const card = page.locator(`[data-receipt-id="${newId}"]`);
    assert(await card.locator('[data-tone="amber"]').count() >= 1, 'the new card has no amber countdown');
    assert(await card.locator('[data-tone="emerald"]').count() >= 1, 'the new card has no emerald countdown');
    return `receipt #${newId} appeared via live refresh with amber and emerald countdowns`;
  });

  await check('A PDF dropped on the upload zone is ingested and listed', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const before = await page.locator('[data-receipt-id]').count();
    const merchant = `Browser Drop Co ${Date.now().toString(36).toUpperCase()}`;
    // The zone uses a hidden <input type=file>; set it directly, as clicking "choose a file".
    await page.setInputFiles('input[type="file"]', {
      name: 'dropped.pdf',
      mimeType: 'application/pdf',
      buffer: (await import('./fixtures.mjs')).buildPdf([merchant, `Date: ${new Date().toISOString().slice(0, 10)}`, 'Widget  $3.00', 'Total  $3.00']),
    });
    await page.waitForFunction((n) => document.querySelectorAll('[data-receipt-id]').length > n, before, { timeout: 30_000 });
    assert(await page.locator('[data-receipt-id]', { hasText: merchant }).count() === 1, `no card for ${merchant}`);
    return `uploaded ${merchant}`;
  });

  await check('Ask My Drawer answers a warranty question and its citation opens the receipt page', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    assert((await page.getByLabel(/API key/i).count()) === 0 && (await page.getByRole('button', { name: /API key/i }).count()) === 0, 'the dashboard still offers an API key field');
    const { status, body } = await askChat('When does my headphones warranty expire?');
    assert(status === 200, `POST /api/chat returned ${status}`);
    assert(body.source === 'local' && body.status === 'answered', `expected the vault to answer, got source ${body.source}, status ${body.status}`);
    const cited = chatAnswer().locator('a[href^="/receipts/"]').first();
    await cited.waitFor({ state: 'visible', timeout: 15_000 });
    const answer = await chatAnswer().innerText();
    assert(/\d{4}-\d{2}-\d{2}|expires/i.test(answer), `unexpected answer: ${answer.slice(0, 80)}`);
    await Promise.all([page.waitForURL(/\/receipts\/\d+/), cited.click()]);
    assert(await page.locator('h1').count() === 1, 'the receipt page has no single h1');
    return `local vault answer cited a receipt; its link opened ${new URL(page.url()).pathname}`;
  });

  await check('Ask My Drawer handles a not-found question without citations', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const { status, body } = await askChat('Did I buy anything from Zanzibar Kite Works?');
    assert(status === 200 && body.source === 'local' && body.status === 'not_found', `POST /api/chat returned ${status}, source ${body.source}, status ${body.status}`);
    await chatAnswer().filter({ hasText: /couldn.t find|no matching/i }).waitFor({ timeout: 15_000 });
    assert(await chatAnswer().locator('a[href^="/receipts/"]').count() === 0, 'a not-found answer still showed citations');
    return 'local vault not_found answered with no citations';
  });

  await check('An unknown receipt shows the themed 404 inside the pane', async () => {
    const response = await page.goto('/receipts/999', { waitUntil: 'networkidle' });
    assert(response?.status() === 404, `status ${response?.status()}`);
    await page.getByRole('heading', { level: 1, name: 'Not in your vault' }).waitFor();
    assert(await page.locator('.pane-frame').count() === 1, 'the 404 page is not inside the pane');
    assert((await page.getAttribute('html', 'lang')) === 'en', 'the rendered 404 page has no lang');
    await page.getByRole('link', { name: 'Back to vault' }).click();
    await page.waitForURL(base + '/');
    return 'themed 404, and "Back to vault" works';
  });

  await check('The calendar export link downloads valid .ics', async () => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const link = page.getByRole('link', { name: /Export upcoming/ });
    if (await link.count() === 0) return 'no upcoming deadlines to export (skipped)';
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    const stream = await download.createReadStream();
    let text = '';
    for await (const chunk of stream) text += chunk;
    assert(text.startsWith('BEGIN:VCALENDAR') && text.trimEnd().endsWith('END:VCALENDAR'), 'not a VCALENDAR body');
    return `downloaded ${download.suggestedFilename()}`;
  });
} catch (error) {
  results.push({ name: 'audit harness', ok: false, detail: error instanceof Error ? error.stack ?? error.message : String(error), ms: 0 });
} finally {
  await context.close();
  await browser.close();
  await server.stop();
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.name} (${r.ms} ms)`);
  if (r.detail) console.log(`    ${r.detail}`);
}
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed against ${projectDir}`);
if (failed.length > 0) process.exitCode = 1;
