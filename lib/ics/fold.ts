// RFC 5545 content-line folding. A content line is at most 75 octets, excluding the CRLF.
// A continuation line starts with one space, which counts toward its 75. The walk is by
// code point and measured in UTF-8 octets, so a multi-byte character or a surrogate pair is
// never split.

export const MAX_LINE_OCTETS = 75;

function octets(codePoint: string): number {
  const cp = codePoint.codePointAt(0) as number;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/**
 * Folds one logical line. Every physical line of the result, the last included, ends with
 * CRLF. Throws RangeError when the line already contains a CR or LF: escape the text first.
 */
export function foldLine(line: string): string {
  if (/[\r\n]/.test(line)) throw new RangeError('foldLine: a content line must not contain CR or LF');
  const physical: string[] = [];
  let current = '';
  let used = 0;
  for (const ch of Array.from(line)) {
    const size = octets(ch);
    if (used + size > MAX_LINE_OCTETS) {
      physical.push(current);
      current = ' ';
      used = 1;
    }
    current += ch;
    used += size;
  }
  physical.push(current);
  return physical.map((p) => `${p}\r\n`).join('');
}

/**
 * Joins folded lines back into logical lines (a CRLF followed by a space or tab is a fold).
 * The result has the logical lines separated by CRLF and no final CRLF, so
 * unfold(foldLine(x)) === x for one logical line x.
 */
export function unfold(text: string): string {
  return text.replace(/\r\n[ \t]/g, '').replace(/\r\n$/, '');
}
