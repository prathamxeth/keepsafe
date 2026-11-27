// Worker-safe text normalization. It mirrors the deterministic text/HTML portions of
// lib/extraction/normalizeText.ts, but intentionally has no pdfjs-dist import.
const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', pound: '£', yen: '¥', cent: '¢' };
function point(value: number): string { return Number.isInteger(value) && value >= 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '\uFFFD'; }
function entities(value: string): string {
  return value.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (match, dec, hex, named) => dec !== undefined ? point(parseInt(dec, 10)) : hex !== undefined ? point(parseInt(hex, 16)) : NAMED[named as string] ?? match);
}
export function cloudNormalizeWhitespace(text: string): string {
  const lines = text.normalize('NFC').replace(/^\uFEFF/, '').replace(/\r\n?|\f|\v|\u2028|\u2029/g, '\n')
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, '').replace(/[^\S\n]+/g, ' ').split('\n').map((line) => line.trim());
  const out: string[] = [];
  for (const line of lines) if (line !== '' || (out.length > 0 && out[out.length - 1] !== '')) out.push(line);
  while (out.at(-1) === '') out.pop();
  return out.join('\n');
}
export function cloudHtmlToText(html: string): string {
  const stripped = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:br|tr|p|li)\b[^>]*>/gi, '\n').replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '');
  return cloudNormalizeWhitespace(entities(stripped)).replace(/\n{2,}/g, '\n');
}
export function cloudText(bytes: Uint8Array, type: 'text' | 'html'): string {
  const value = new TextDecoder('utf-8').decode(bytes);
  return type === 'html' ? cloudHtmlToText(value) : cloudNormalizeWhitespace(value);
}
