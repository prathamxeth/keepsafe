/**
 * Stage (a): detect the document type from the bytes alone.
 * The file extension and any declared MIME type are never consulted.
 */

export type DetectedType = 'pdf' | 'png' | 'jpeg' | 'html' | 'text' | 'unsupported_type';

const HTML_SNIFF_BYTES = 2048;

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

/** True when the bytes are strictly valid UTF-8 and contain no NUL byte. */
function isUtf8WithoutNul(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function detectType(bytes: Uint8Array): DetectedType {
  // %PDF-
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  // 89 50 4E 47
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png';
  // FF D8 FF
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';

  if (!isUtf8WithoutNul(bytes)) return 'unsupported_type';

  // The first 2 KB may end inside a multi-byte character, so decode leniently.
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, HTML_SNIFF_BYTES)).toLowerCase();
  return head.includes('<html') || head.includes('<body') ? 'html' : 'text';
}
