#!/usr/bin/env node
// End-to-end audit of PaperTrail over HTTP, as a user and an AI agent see it. It starts its own
// production server with a temporary vault (scripts/audit/server.mjs), so it never touches yours.
//
//   npm run build && npm run audit            # audits the build in this folder
//   node scripts/audit/http-audit.mjs --project <dir>
//
// It covers what the server renders and answers: pages, assets, accessibility markup, every API,
// and the server log. Clicks, Escape, the console and screenshots need a real browser:
// scripts/audit/browser-audit.mjs.
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { REPO_ROOT, startIsolatedServer } from './server.mjs';
import { a11yProblems, buildPdf, buildPng, corruptPng, elements, icsReport, openTags, simulatedEmail, todayUtc, visibleMarkup } from './fixtures.mjs';

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const projectDir = path.resolve(argValue('--project') ?? REPO_ROOT);

const results = [];
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? '', ms: Date.now() - started });
  } catch (error) {
    results.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
  }
}

const server = await startIsolatedServer({ projectDir });
const base = server.url;
const sameOrigin = { Origin: base };

async function get(pathname, init = {}) {
  const res = await fetch(base + pathname, { redirect: 'manual', signal: AbortSignal.timeout(60_000), ...init });
  return { res, text: await res.text() };
}
async function postJson(pathname, body, headers = sameOrigin) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  return { res, body: await res.json().catch(() => null) };
}
async function upload(name, bytes, type) {
  const form = new FormData();
  form.append('files', new Blob([bytes], { type }), name);
  const res = await fetch(`${base}/api/ingest/upload`, { method: 'POST', headers: sameOrigin, body: form, signal: AbortSignal.timeout(120_000) });
  return { res, body: await res.json().catch(() => null) };
}
const version = async () => (await (await fetch(`${base}/api/vault/version`)).json()).version;
/** The markup of one receipt card on the dashboard, or undefined. */
const cardOf = (html, id) => new RegExp(`<a\\b[^>]*data-receipt-id="${id}"[^>]*>([\\s\\S]*?)</a>`).exec(visibleMarkup(html))?.[1];
const photoPresent = existsSync(path.join(projectDir, 'public', 'bg-sky.jpg'));
// The sky picture is the whole browser window, so no second window may be drawn over it.
const OLD_CHROME = /\bbw-[a-z]|id="papertrail-address"|role="toolbar"/;
const stamp = Date.now().toString(36).toUpperCase();
const today = todayUtc();

let firstId;
let dashboard;

try {
  await check('The dashboard renders inside the content pane of the sky picture, with glass cards and no second browser window', async () => {
    const { res, text } = await get('/');
    assert(res.status === 200, `GET / returned ${res.status}`);
    dashboard = text;
    const markup = visibleMarkup(text);
    assert(photoPresent, 'public/bg-sky.jpg does not exist, but the stylesheet paints it');
    const paneClass = (cls) => new RegExp(`\\bclass="[^\"]*\\b${cls}\\b[^\"]*"`, 'g');
    for (const cls of ['pane-frame', 'pane-scroll']) {
      assert((markup.match(paneClass(cls)) ?? []).length === 1, `expected exactly one element with class ${cls}`);
    }
    assert(!OLD_CHROME.test(markup), 'the page still draws browser chrome (tabs, toolbar or address bar) over the picture');
    const paneScrollAt = markup.search(paneClass('pane-scroll'));
    assert(paneScrollAt >= 0 && paneScrollAt < markup.indexOf('<header'), 'the dashboard is not inside the pane');
    const body = openTags(markup, 'body')[0] ?? {};
    assert(body.style === undefined, `the body has an inline style: ${body.style}`);
    const glass = (markup.match(/ogui-glass/g) ?? []).length;
    assert(glass >= 8, `only ${glass} glass surfaces`);
    firstId = /data-receipt-id="(\d+)"/.exec(markup)?.[1];
    assert(firstId !== undefined, 'no receipt cards');
    return `${glass} glass surfaces, ${(markup.match(/data-receipt-id=/g) ?? []).length} receipt cards, in one pane over bg-sky.jpg`;
  });

  await check('Every stylesheet, script, icon and manifest the page references loads', async () => {
    const urls = new Set();
    for (const m of dashboard.matchAll(/<(?:link|script)\b[^>]*?\s(?:href|src)="(\/[^"]*)"/g)) urls.add(m[1].replace(/&amp;/g, '&'));
    const failed = [];
    let css = '';
    for (const url of urls) {
      const { res, text } = await get(url);
      if (res.status !== 200) failed.push(`${url} ${res.status}`);
      if (url.endsWith('.css')) css += text;
    }
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      if (m[1].startsWith('data:')) continue;
      const { res } = await get(m[1]);
      if (res.status !== 200) failed.push(`CSS url(${m[1]}) ${res.status}`);
    }
    assert(failed.length === 0, failed.join('; '));
    // The picture is the page background: cover, anchored at the top centre, drawn once.
    const bodyRule = [...css.matchAll(/(?:^|[}\s])body\{([^}]*)\}/g)].map((m) => m[1]).find((r) => r.includes('background-image')) ?? '';
    for (const [name, pattern] of [
      ['image', /background-image:url\(['"]?\/bg-sky\.jpg['"]?\)/],
      ['size', /background-size:cover(?:;|$)/],
      ['position', /background-position:(?:center )?top(?:;|$)/],
      ['repeat', /background-repeat:no-repeat(?:;|$)/],
    ]) assert(pattern.test(bodyRule), `body background ${name}: {${bodyRule}}`);
    assert((bodyRule.match(/url\(/g) ?? []).length === 1 && !bodyRule.includes('gradient'), 'the body paints something besides the picture');
    assert(!/\.bw-[a-z]/.test(css), 'the stylesheet still has browser-chrome rules');
    for (const token of ['--bg-w:', '--bg-h:', '--pane-x0:', '--pane-x1:', '--pane-y0:', '--pane-y1:']) assert(css.includes(token), `the stylesheet has no ${token}`);
    // The pane is one fixed box on the picture, and the page scrolls inside it, so the fixed drawer
    // and its scrim cover exactly the pane.
    const scroll = /\.pane-scroll\{([^}]*)\}/.exec(css)?.[1] ?? '';
    assert(scroll.includes('overflow-y:auto') && scroll.includes('height:100%'), `.pane-scroll does not scroll: {${scroll}}`);
    const frame = /\.pane-frame\{([^}]*)\}/.exec(css)?.[1] ?? '';
    assert(frame.includes('position:fixed') && frame.includes('contain:layout') && frame.includes('overflow:hidden'), `.pane-frame is not a fixed containing block: {${frame}}`);
    const photo = await fetch(`${base}/bg-sky.jpg`);
    assert(photo.status === 200 && (photo.headers.get('content-type') ?? '').startsWith('image/jpeg'), `/bg-sky.jpg answers ${photo.status} ${photo.headers.get('content-type')}`);
    const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
    assert(manifest.share_target?.action === '/api/ingest/share-target', 'the manifest has no share target');
    for (const icon of manifest.icons) {
      const { res } = await get(icon.src);
      assert(res.status === 200, `manifest icon ${icon.src} returned ${res.status}`);
    }
    return `${urls.size} referenced URLs and ${manifest.icons.length} manifest icons answer 200`;
  });

  await check('A receipt card opens the drawer, and the drawer can be closed', async () => {
    const { res, text } = await get(`/?receipt=${firstId}`);
    assert(res.status === 200, `GET /?receipt=${firstId} returned ${res.status}`);
    const markup = visibleMarkup(text);
    assert(markup.includes(`papertrail://vault/receipts/${firstId}`), 'the drawer does not show the receipt location');
    const sheet = openTags(markup, 'aside').find((a) => (a.class ?? '').includes('ogui-sheet'));
    assert(sheet !== undefined, 'no drawer');
    assert(markup.includes(`id="${sheet['aria-labelledby']}"`), 'the drawer is not labelled by its title');
    assert(sheet.role === 'dialog' && sheet['aria-modal'] === 'true', 'the drawer is not a modal dialog (role="dialog" aria-modal="true")');
    const closers = elements(markup, 'a').filter((a) => a.attrs['aria-label'] === 'Close receipt details');
    assert(closers.length === 2 && closers.every((a) => a.attrs.href === '/'), 'the backdrop and the close button do not both lead to /');
    assert(closers.some((a) => a.attrs.tabindex === '-1'), 'the backdrop is in the tab order');
    assert(elements(markup, 'a').some((a) => a.attrs.href === `/receipts/${firstId}`), 'no full-page link');
    // The dashboard behind a modal drawer must be inert, and must not be when the drawer is closed.
    assert(/<div inert=""><header\b/.test(markup), 'the dashboard behind the open drawer is not inert');
    assert(!/\sinert=""/.test(visibleMarkup(dashboard)), 'the dashboard is inert with no drawer open');
    return 'modal dialog; backdrop and close button lead to /; the content behind is inert; Escape and clicks need the browser audit';
  });

  // A page whose notFound() runs outside every Suspense boundary is sent by Next.js 15 as an empty
  // error shell (<html id="__next_error__">) with the real page inlined as data, and the browser
  // renders it. That is how the status can be a true 404, so such a page is checked in its payload
  // here and rendered by the browser audit.
  const isErrorShell = (html) => /<html\b[^>]*\bid="__next_error__"/.test(html);

  await check('Pages pass the static accessibility checks', async () => {
    const pages = ['/', `/?receipt=${firstId}`, `/receipts/${firstId}`, '/no-such-page'];
    const found = [];
    for (const page of pages) {
      const { text } = await get(page);
      assert(!isErrorShell(text), `${page} is a client-rendered error shell, so it cannot be checked statically`);
      for (const problem of a11yProblems(text)) found.push(`${page}: ${problem}`);
    }
    assert(found.length === 0, found.join('\n      '));
    return `${pages.length} pages: lang, title, one h1, heading order, names, labels, ids, ARIA references, icons`;
  });

  await check('An unknown receipt is a real 404 with the themed page', async () => {
    const { res, text } = await get('/receipts/999');
    assert(res.status === 404, `GET /receipts/999 returned ${res.status}`);
    // The themed page: rendered by the server, or inlined in Next's error shell for the browser to
    // render. In the shell the pane around it is only in the JS bundle; the browser audit checks it
    // and the page's h1 after rendering.
    for (const marker of ['Not in your vault', 'Back to vault']) assert(text.includes(marker), `the 404 response has no "${marker}"`);
    const shell = isErrorShell(text);
    if (!shell) {
      assert(visibleMarkup(text).includes('class="pane-frame"'), 'the server-rendered 404 page is not inside the pane');
    }
    for (const page of ['/receipts/abc', '/receipts/0', '/no-such-page']) {
      const r = await get(page);
      assert(r.res.status === 404, `GET ${page} returned ${r.res.status}`);
      assert(r.text.includes('Not in your vault'), `${page} is not the themed not-found page`);
    }
    return `/receipts/999, /receipts/abc, /receipts/0 and /no-such-page answer 404 with the themed page${shell ? ' (receipt ids: rendered in the browser from the inlined page)' : ''}`;
  });

  let emailId;
  await check('POST /api/ingest/email adds a receipt with an amber return and an emerald warranty countdown', async () => {
    const before = await version();
    const payload = simulatedEmail();
    const first = await postJson('/api/ingest/email', payload);
    assert(first.res.status === 201 && first.body?.results?.[0]?.status === 'created', `got ${first.res.status} ${JSON.stringify(first.body)}`);
    emailId = first.body.results[0].receiptId;
    assert((await version()) !== before, 'the vault version did not change, so live refresh would not notice');
    const card = cardOf((await get('/')).text, emailId);
    assert(card !== undefined, `the dashboard has no card for receipt #${emailId}`);
    assert(card.includes('data-tone="amber"'), 'the new card has no amber countdown');
    assert(card.includes('data-tone="emerald"'), 'the new card has no emerald countdown');
    const again = await postJson('/api/ingest/email', payload);
    assert(again.res.status === 200 && again.body?.results?.[0]?.status === 'duplicate', `the same email again returned ${again.res.status}`);
    const ics = await get(`/api/receipts/${emailId}/calendar.ics`);
    assert(ics.res.status === 200, `the receipt calendar returned ${ics.res.status}`);
    const report = icsReport(ics.text);
    assert(report.problems.length === 0 && report.events === 2, `receipt .ics: ${report.problems.join('; ') || `${report.events} events`}`);
    return `receipt #${emailId}: amber return, emerald warranty; version changed; resend is a duplicate; its .ics has 2 events`;
  });

  await check('A PDF upload becomes a receipt on the dashboard', async () => {
    const merchant = `Audit Paper Co ${stamp}`;
    const pdf = buildPdf([merchant, `Date: ${today}`, 'Notebook  $4.50', 'Pens  $3.25', 'Total  $7.75']);
    const { res, body } = await upload('audit-receipt.pdf', pdf, 'application/pdf');
    const r = body?.results?.[0];
    assert(res.status === 201 && r?.status === 'created', `got ${res.status} ${JSON.stringify(body)}`);
    const card = cardOf((await get('/')).text, r.receiptId);
    assert(card?.includes(merchant), `the dashboard has no card for ${merchant}`);
    return `receipt #${r.receiptId}, ${merchant}`;
  });

  await check('A PNG upload is read by OCR and becomes a receipt', async () => {
    const png = await buildPng([`Audit Snapshot ${stamp}`, `Date: ${today}`, 'Coffee Beans  $12.00', 'Total  $12.00']);
    assert(png !== null, '@napi-rs/canvas is not installed, so no test PNG could be drawn');
    const { res, body } = await upload('audit-receipt.png', png, 'image/png');
    const r = body?.results?.[0];
    const hint = server.ocrDir === null ? ' (no OCR language data was found and OCR needs a download)' : '';
    assert(res.status === 201 && (r?.status === 'created' || r?.status === 'needs_review'), `got ${res.status} ${JSON.stringify(body)}${hint}`);
    assert(cardOf((await get('/')).text, r.receiptId) !== undefined, `the dashboard has no card for receipt #${r.receiptId}`);
    return `receipt #${r.receiptId}, ${r.status}${r.reasons.length > 0 ? ` (${r.reasons.join(', ')})` : ''}`;
  });

  await check('A corrupt PNG is refused and the server stays up without an uncaught error', async () => {
    const logBefore = server.log.length;
    const { res, body } = await upload('broken.png', corruptPng(), 'image/png');
    assert(res.status === 422, `got ${res.status} ${JSON.stringify(body)}`);
    assert(server.alive(), 'the server process exited');
    assert((await fetch(`${base}/api/vault/version`)).ok, 'the server stopped answering');
    const logged = server.log.slice(logBefore).join('');
    assert(!/uncaught|^Error: /im.test(logged.replace(/^libpng error.*$/gm, '')), `the server logged an error:\n${logged.trim()}`);
    return `422 ${body.results[0].status} (${body.results[0].reasons.join(', ')}); still answering`;
  });

  const ask = async (question) => {
    const { res, body } = await postJson('/api/ask', { question });
    assert(res.status === 200, `"${question}" returned ${res.status} ${JSON.stringify(body)}`);
    return body;
  };
  const citedPageShows = async (citation) => {
    const { res, text } = await get(`/receipts/${citation.receipt_id}`);
    assert(res.status === 200, `the cited /receipts/${citation.receipt_id} returned ${res.status}`);
    assert(citation.merchant === null || text.includes(citation.merchant), `/receipts/${citation.receipt_id} does not show ${citation.merchant}`);
  };

  await check('Ask My Drawer: a warranty question cites the receipt, and the citation link opens it', async () => {
    const body = await ask('When does my headphones warranty expire?');
    const c = body.citations.find((x) => x.field === 'warranty_expires_on');
    assert(body.status === 'answered' && c !== undefined, `status ${body.status}, citations ${JSON.stringify(body.citations)}`);
    await citedPageShows(c);
    return `"${body.answer.split('\n')[0]}" cites #${c.receipt_id}`;
  });

  await check('Ask My Drawer: total spend is an aggregate of cited receipts', async () => {
    const body = await ask('Total spent in March 2024');
    const agg = body.citations.find((x) => x.kind === 'aggregate');
    assert(body.status === 'answered' && agg?.amount_display && agg.receipt_ids?.length > 0, `status ${body.status}, citations ${JSON.stringify(body.citations)}`);
    for (const id of agg.receipt_ids) await citedPageShows({ receipt_id: id, merchant: null });
    return `${agg.amount_display} over receipts ${agg.receipt_ids.map((id) => `#${id}`).join(', ')}`;
  });

  await check('Ask My Drawer: the price hike is cited with its exact increase', async () => {
    const body = await ask('Which price went up?');
    const c = body.citations.find((x) => x.field === 'price_hike');
    assert(body.status === 'answered' && c?.delta_display, `status ${body.status}, citations ${JSON.stringify(body.citations)}`);
    await citedPageShows(c);
    return `${c.merchant} +${c.delta_display}, #${c.receipt_id}`;
  });

  await check('Ask My Drawer: a question with no matching receipt is not_found, with no citations', async () => {
    const body = await ask('Did I buy anything from Zanzibar Kite Works?');
    assert(body.status === 'not_found' && body.citations.length === 0, `status ${body.status}, ${body.citations.length} citations: ${body.answer}`);
    const bad = await postJson('/api/ask', {});
    assert(bad.res.status === 400, `an empty request returned ${bad.res.status}`);
    return `"${body.answer.split('\n')[0]}"; an empty request is 400`;
  });

  await check('The bulk calendar export downloads valid .ics data', async () => {
    const { res, text } = await get('/api/calendar.ics');
    assert(res.status === 200, `GET /api/calendar.ics returned ${res.status} ${text}`);
    assert((res.headers.get('content-type') ?? '').startsWith('text/calendar'), `content type ${res.headers.get('content-type')}`);
    assert(/attachment; filename="papertrail-deadlines\.ics"/.test(res.headers.get('content-disposition') ?? ''), 'not offered as a download');
    const report = icsReport(text);
    assert(report.problems.length === 0, report.problems.join('; '));
    assert(report.uids.includes(`receipt-${emailId}-return@papertrail.local`), 'the simulated email receipt is not in the export');
    const bad = await get('/api/calendar.ics?kind=bogus');
    assert(bad.res.status === 400, `?kind=bogus returned ${bad.res.status}`);
    return `${report.events} events, CRLF lines of at most 75 octets`;
  });

  await check('llms.txt describes the site for AI agents, and its links work', async () => {
    const { res, text } = await get('/llms.txt');
    assert(res.status === 200, `GET /llms.txt returned ${res.status}`);
    assert(/^text\/(plain|markdown)/.test(res.headers.get('content-type') ?? ''), `content type ${res.headers.get('content-type')}`);
    assert(text.startsWith('# KeepSafe'), 'it does not start with "# KeepSafe"');
    for (const endpoint of ['/receipts/', '/api/ask', '/api/calendar.ics', '/manifest.webmanifest', '/api/ingest/upload', '/api/ingest/email', '/api/vault/version']) {
      assert(text.includes(endpoint), `it does not mention ${endpoint}`);
    }
    // An agent follows links with GET, so each must answer 200 on any vault, even a fresh one.
    const links = [...new Set([...text.matchAll(/\]\((\/[^)\s]*)\)/g)].map((m) => m[1]))];
    for (const link of links) {
      const r = await get(link);
      assert(r.res.status === 200, `its link ${link} returned ${r.res.status}`);
    }
    // The endpoints it describes behave as described.
    const ask = await postJson('/api/ask', { question: 'Which price went up?' });
    assert(ask.res.status === 200 && ['answered', 'not_found'].includes(ask.body?.status), `POST /api/ask returned ${ask.res.status}`);
    return `${links.length} links, all 200; POST /api/ask answers as described`;
  });

  await check('A cross-site browser POST is refused', async () => {
    const { res, body } = await postJson('/api/ingest/email', simulatedEmail(), { Origin: 'https://attacker.example' });
    assert(res.status === 403 && body?.error === 'cross_origin_forbidden', `got ${res.status} ${JSON.stringify(body)}`);
    return '403 cross_origin_forbidden';
  });

  await check('The server logged no errors or warnings', async () => {
    const lines = server.log.join('').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '');
    const expected = (l) => /^libpng error: /.test(l); // printed by the PNG decoder for the corrupt-PNG check
    const bad = lines.filter((l) => !expected(l) && /error|warn|⨯|⚠|uncaught|exception/i.test(l));
    assert(bad.length === 0, bad.slice(0, 12).join('\n      '));
    return `${lines.length} log lines, none an error`;
  });
} finally {
  await server.stop();
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.name} (${r.ms} ms)`);
  if (r.detail) console.log(`    ${r.detail}`);
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed against ${projectDir}`);
if (failed.length > 0) {
  console.log('\nServer log:\n' + server.log.join('').trim());
  process.exitCode = 1;
}
