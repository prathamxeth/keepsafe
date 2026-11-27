// Provenance: every extracted amount, date, and merchant must come from a substring
// of the document. A value without a source substring is discarded before validation.
import type { ParsedReceipt, ProvenanceEntry } from '../types';

export class ProvenanceTracker {
  readonly entries: ProvenanceEntry[] = [];

  constructor(private readonly text: string) {}

  /**
   * Returns `value` and records its source when `source` is a non-empty substring of
   * the document. Otherwise returns null and records nothing, so the value is discarded.
   */
  accept<T>(field: string, value: T | null, source: string | null | undefined, note?: string): T | null {
    if (value === null || !source || !this.text.includes(source)) return null;
    this.entries.push(note === undefined ? { field, source } : { field, source, note });
    return value;
  }

  /** Records a source for a field without a scalar value (for example a term decision). */
  record(field: string, source: string, note?: string): boolean {
    return this.accept(field, true, source, note) !== null;
  }
}

/**
 * Final guard run by the registry on every template result. Drops any amount, date,
 * merchant, or line item that has no provenance entry, and downgrades a printed or
 * standard term without a source to `none` (no deadline), never to a default.
 * Does not mutate its input.
 */
export function discardUnsourced(parsed: ParsedReceipt): ParsedReceipt {
  const sourced = new Set(parsed.provenance.map((p) => p.field));
  const keep = <T>(field: string, value: T | null): T | null => (sourced.has(field) ? value : null);
  const term = (field: string, spec: ParsedReceipt['return_term']): ParsedReceipt['return_term'] =>
    (spec.source === 'printed' || spec.source === 'standard') && !sourced.has(field)
      ? { source: 'none' }
      : spec;
  return {
    ...parsed,
    merchant: keep('merchant', parsed.merchant),
    purchase_date: keep('purchase_date', parsed.purchase_date),
    tax_minor: keep('tax_minor', parsed.tax_minor),
    tip_minor: keep('tip_minor', parsed.tip_minor),
    total_minor: keep('total_minor', parsed.total_minor),
    line_items: parsed.line_items.filter((_, i) => sourced.has(`line_items[${i}]`)),
    return_term: term('return_term', parsed.return_term),
    warranty_term: term('warranty_term', parsed.warranty_term),
  };
}
