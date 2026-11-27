// Display formatting. Amounts come from formatMoney (integer and string arithmetic only) and dates
// are rearranged as strings, so no rounding or time zone can change a stored value.
import { formatMoney } from '@/lib/extraction/money';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2024-03-14' becomes 'Mar 14, 2024'. Anything else is returned unchanged. */
export function formatDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[3])}, ${m[1]}` : iso;
}

/** A stored amount, for example '$349.99' or 'JPY 1,848'. Null when it has no currency to show it in. */
export function formatAmount(minor: number | null, currency: string | null, exponent: number | null): string | null {
  if (minor === null || currency === null || exponent === null) return null;
  return formatMoney(minor, currency, exponent);
}

/** A signed change, for example '+$2.50' or '-$1.00'. */
export function formatDelta(minor: number | null, currency: string | null, exponent: number | null): string | null {
  const amount = formatAmount(minor, currency, exponent);
  if (amount === null || minor === null) return null;
  return minor > 0 ? `+${amount}` : amount;
}
