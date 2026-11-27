// Test documents and checks shared by the HTTP audit and the browser audit.

/** Today in UTC, 'YYYY-MM-DD': the day the dashboard counts countdowns from. */
export const todayUtc = () => new Date().toISOString().slice(0, 10);

/** A one-page text PDF in Helvetica, as test/helpers/pdf.ts builds. No parentheses or backslashes in `lines`. */
export function buildPdf(lines) {
  const content = `BT /F1 12 Tf 72 700 Td ${lines.map((l, i) => `${i === 0 ? '' : '0 -20 Td '}(${l}) Tj`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A PNG with printed text, for the OCR tier. Null when @napi-rs/canvas (installed with pdfjs-dist) is missing. */
export async function buildPng(lines) {
  let createCanvas;
  try {
    ({ createCanvas } = await import('@napi-rs/canvas'));
  } catch {
    return null;
  }
  const canvas = createCanvas(960, 120 + lines.length * 90);
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000000';
  g.font = '44px sans-serif';
  lines.forEach((line, i) => g.fillText(line, 60, 100 + i * 90));
  return canvas.toBuffer('image/png');
}

/** Bytes that start like a PNG but are not an image, as a broken upload sends. */
export const corruptPng = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

/** The payload "Simulate email receipt" posts (components/simulateEmailPayload.ts): dated today, 14-day return, 1-year warranty. */
export function simulatedEmail(now = Date.now()) {
  const receivedAt = new Date(now).toISOString();
  const order = `NW-${now.toString(36).toUpperCase()}`;
  const body = [
    'Northwind Electronics',
    'Order confirmation',
    `Order #${order}`,
    `Date: ${receivedAt.slice(0, 10)}`,
    '',
    'USB-C Docking Station   $129.99',
    '2 x HDMI Cable   $19.98',
    '',
    'Subtotal   $149.97',
    'Sales Tax   $12.37',
    'Total   $162.34',
    '',
    '14-day return policy. Returns accepted with receipt.',
    '1-year limited warranty.',
    'Thank you for shopping with Northwind.',
    '',
  ].join('\n');
  return { from: 'orders@northwind.example', subject: `Your Northwind order ${order}`, body, bodyFormat: 'text', receivedAt };
}

/** RFC 5545 basics: CRLF lines of at most 75 octets, balanced components, and the required event properties. */
export function icsReport(text) {
  const problems = [];
  if (!text.endsWith('\r\n')) problems.push('does not end with CRLF');
  const physical = text.split('\r\n');
  physical.pop();
  physical.forEach((line, i) => {
    if (/[\r\n]/.test(line)) problems.push(`line ${i + 1} has a bare CR or LF`);
    const octets = Buffer.byteLength(line, 'utf8');
    if (octets > 75) problems.push(`line ${i + 1} is ${octets} octets`);
  });
  const lines = [];
  for (const line of physical) {
    if (/^[ \t]/.test(line) && lines.length > 0) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
  }
  if (lines[0] !== 'BEGIN:VCALENDAR') problems.push('the first line is not BEGIN:VCALENDAR');
  if (lines.at(-1) !== 'END:VCALENDAR') problems.push('the last line is not END:VCALENDAR');
  if (!lines.includes('VERSION:2.0')) problems.push('no VERSION:2.0');
  if (!lines.some((l) => l.startsWith('PRODID:'))) problems.push('no PRODID');
  const stack = [];
  const events = [];
  for (const line of lines) {
    const begin = /^BEGIN:(.+)$/.exec(line);
    const end = /^END:(.+)$/.exec(line);
    if (begin) {
      stack.push(begin[1]);
      if (begin[1] === 'VEVENT') events.push([]);
    } else if (end) {
      if (stack.pop() !== end[1]) problems.push(`END:${end[1]} does not close the open component`);
    } else if (stack.at(-1) === 'VEVENT') {
      events.at(-1).push(line);
    }
  }
  if (stack.length > 0) problems.push(`unclosed: ${stack.join(', ')}`);
  const required = [
    ['UID', /^UID:.+/],
    ['DTSTAMP', /^DTSTAMP:\d{8}T\d{6}Z$/],
    ['DTSTART', /^DTSTART(;VALUE=DATE)?:\d{8}/],
    ['SUMMARY', /^SUMMARY:.+/],
  ];
  events.forEach((event, i) => {
    for (const [name, re] of required) if (!event.some((l) => re.test(l))) problems.push(`event ${i + 1} has no valid ${name}`);
  });
  return { problems, events: events.length, uids: lines.filter((l) => l.startsWith('UID:')).map((l) => l.slice(4)) };
}

// ── Static HTML checks. React's server output is well formed, so these small parsers are enough. ──

const decode = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function parseAttrs(source) {
  const attrs = {};
  for (const m of source.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*"([^"]*)")?/g)) attrs[m[1].toLowerCase()] = m[2] === undefined ? '' : decode(m[2]);
  return attrs;
}

const textOf = (inner) => decode(inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** The page without scripts, styles and comments: the payload Next inlines would look like markup. */
export const visibleMarkup = (html) =>
  html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');

/** Elements that cannot nest inside themselves (a, button, label, headings), with their text. */
export function elements(markup, tag) {
  return [...markup.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => ({
    attrs: parseAttrs(m[1]),
    text: textOf(m[2]),
  }));
}

/** Opening tags (including void elements such as input), as attribute maps. */
export function openTags(markup, tag) {
  return [...markup.matchAll(new RegExp(`<${tag}\\b([^>]*?)/?>`, 'gi'))].map((m) => parseAttrs(m[1]));
}

/** Names, labels, headings, ids and ARIA references that a screen reader depends on. */
export function a11yProblems(html) {
  const markup = visibleMarkup(html);
  const problems = [];
  if (!openTags(markup, 'html')[0]?.lang) problems.push('<html> has no lang');
  if (!elements(html, 'title')[0]?.text) problems.push('the page has no <title>');

  const headings = [...markup.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({ level: Number(m[1]), text: textOf(m[2]) }));
  const h1s = headings.filter((h) => h.level === 1).length;
  if (h1s !== 1) problems.push(`${h1s} <h1> elements (want exactly 1)`);
  if (headings.length > 0 && headings[0].level !== 1) problems.push(`the first heading is h${headings[0].level} ("${headings[0].text}")`);
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level > headings[i - 1].level + 1) problems.push(`heading level jumps from h${headings[i - 1].level} to h${headings[i].level} ("${headings[i].text}")`);
  }

  const named = (e) => e.text !== '' || e.attrs['aria-label'] || e.attrs['aria-labelledby'] || e.attrs.title;
  for (const b of elements(markup, 'button')) if (!named(b)) problems.push(`a button has no accessible name (class "${b.attrs.class ?? ''}")`);
  for (const a of elements(markup, 'a')) if (a.attrs.href !== undefined && !named(a)) problems.push(`a link has no accessible name (href "${a.attrs.href}")`);

  const ids = [...markup.matchAll(/\sid="([^"]*)"/g)].map((m) => decode(m[1]));
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) problems.push(`duplicate id "${id}"`);
    seen.add(id);
  }
  const labelled = new Set(openTags(markup, 'label').map((l) => l.for).filter(Boolean));
  for (const tag of ['input', 'select', 'textarea']) {
    for (const field of openTags(markup, tag)) {
      if (field.type === 'hidden' || 'hidden' in field) continue;
      if (!field['aria-label'] && !field['aria-labelledby'] && !(field.id && labelled.has(field.id))) {
        problems.push(`a ${tag} has no label (id "${field.id ?? ''}", name "${field.name ?? ''}")`);
      }
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'for']) {
    for (const m of markup.matchAll(new RegExp(`\\s${attr}="([^"]*)"`, 'g'))) {
      for (const ref of decode(m[1]).split(/\s+/).filter(Boolean)) if (!seen.has(ref)) problems.push(`${attr} points at a missing id "${ref}"`);
    }
  }
  for (const svg of openTags(markup, 'svg')) {
    if (svg['aria-hidden'] !== 'true' && !(svg.role === 'img' && (svg['aria-label'] || svg['aria-labelledby']))) problems.push('an svg is neither hidden nor labelled');
  }
  for (const img of openTags(markup, 'img')) if (img.alt === undefined) problems.push(`an img has no alt (src "${img.src ?? ''}")`);
  return problems;
}
