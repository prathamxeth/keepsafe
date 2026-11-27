// RFC 5545 TEXT escaping.

/**
 * Escapes a TEXT value. Order matters: the backslash goes first so the backslashes added for
 * the other characters are not escaped again. Line breaks (CRLF, LF, CR) become the two
 * characters `\n`. Other control characters are removed, except tab.
 */
export function escapeText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\n|\r/g, '\\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Reverses escapeText in one left-to-right pass, so `\\n` (an escaped backslash then an
 * `n`) is not misread as a line break. `\N` is accepted as a line break too (RFC 5545).
 * An unknown escape keeps the character after the backslash.
 */
export function unescapeText(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\' || i === s.length - 1) {
      out += c;
      continue;
    }
    const next = s[++i];
    out += next === 'n' || next === 'N' ? '\n' : next;
  }
  return out;
}
