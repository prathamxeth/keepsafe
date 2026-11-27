-- Recurring-bill and price-hike detection (additive; 0001 is unchanged).
ALTER TABLE receipts ADD COLUMN series_key TEXT;   -- merchant_key + '|' + item key; NULL when not computable
ALTER TABLE alerts   ADD COLUMN severity TEXT NOT NULL DEFAULT 'info'
                     CHECK (severity IN ('info','warning','critical'));
CREATE INDEX idx_receipts_series ON receipts (merchant_key, series_key, currency, purchase_date)
  WHERE series_key IS NOT NULL;
