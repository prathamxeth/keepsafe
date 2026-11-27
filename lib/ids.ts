// Receipt ids arrive in route params and search params as text. Only a canonical positive decimal
// is accepted: no sign, no leading zero, no whitespace, at most 16 digits, and a safe integer.
const ID_RE = /^[1-9][0-9]{0,15}$/;

export function parseReceiptId(value: string | string[] | null | undefined): number | null {
  if (typeof value !== 'string' || !ID_RE.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}
