CREATE TABLE receipts (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  file_sha256           TEXT    NOT NULL UNIQUE
                        CHECK (length(file_sha256) = 64 AND file_sha256 NOT GLOB '*[^0-9a-f]*'),
  original_filename     TEXT    NOT NULL,
  stored_path           TEXT    NOT NULL,                -- data/vault/<sha256>.<ext>
  mime_type             TEXT    NOT NULL,
  source                TEXT    NOT NULL CHECK (source IN ('watcher','upload','email','seed')),
  source_meta           TEXT    CHECK (source_meta IS NULL OR json_valid(source_meta)),

  merchant              TEXT,
  merchant_key          TEXT,                            -- lowercased, punctuation-stripped; recurring-bill matching
  purchase_date         TEXT    CHECK (purchase_date IS NULL OR
                          (purchase_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND date(purchase_date) = purchase_date)),   -- rejects 2023-02-30
  currency              TEXT    CHECK (currency IS NULL OR
                          (length(currency) = 3 AND currency = upper(currency))),
  minor_unit_exponent   INTEGER CHECK (minor_unit_exponent IS NULL OR minor_unit_exponent BETWEEN 0 AND 4),

  tax_minor             INTEGER CHECK (tax_minor   IS NULL OR (typeof(tax_minor)   = 'integer' AND tax_minor   >= 0)),
  tip_minor             INTEGER CHECK (tip_minor   IS NULL OR (typeof(tip_minor)   = 'integer' AND tip_minor   >= 0)),
  total_minor           INTEGER CHECK (total_minor IS NULL OR (typeof(total_minor) = 'integer' AND total_minor >= 0)),
  -- total_minor - (SUM(line_items.amount_minor) + COALESCE(tax_minor,0) + COALESCE(tip_minor,0)),
  -- computed by persistReceipt() inside the insert transaction.
  -- When total_minor IS NULL there is nothing to balance against, so the value is the placeholder 0.
  balance_delta_minor   INTEGER NOT NULL DEFAULT 0 CHECK (typeof(balance_delta_minor) = 'integer'),

  return_window_days        INTEGER CHECK (return_window_days IS NULL OR return_window_days > 0),
  return_window_is_estimated INTEGER NOT NULL DEFAULT 0 CHECK (return_window_is_estimated IN (0,1)),
  return_deadline           TEXT    CHECK (return_deadline  IS NULL OR date(return_deadline)  = return_deadline),
  warranty_days             INTEGER CHECK (warranty_days IS NULL OR warranty_days > 0),
  warranty_is_estimated     INTEGER NOT NULL DEFAULT 0 CHECK (warranty_is_estimated IN (0,1)),
  warranty_expires_on       TEXT    CHECK (warranty_expires_on IS NULL OR date(warranty_expires_on) = warranty_expires_on),

  is_recurring              INTEGER NOT NULL DEFAULT 0 CHECK (is_recurring IN (0,1)),
  price_hike_detected       INTEGER NOT NULL DEFAULT 0 CHECK (price_hike_detected IN (0,1)),
  price_hike_delta_minor    INTEGER CHECK (price_hike_delta_minor IS NULL OR typeof(price_hike_delta_minor) = 'integer'),

  extraction_method     TEXT    NOT NULL CHECK (extraction_method IN ('deterministic','ocr','vision')),
  confidence            INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  needs_review          INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  review_reasons        TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(review_reasons)),
  created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),

  -- currency and exponent are set together or not at all
  CHECK ((currency IS NULL) = (minor_unit_exponent IS NULL)),
  -- a receipt may only have empty core fields if it is flagged for review
  CHECK (needs_review = 1 OR (merchant IS NOT NULL AND purchase_date IS NOT NULL
                              AND total_minor IS NOT NULL AND currency IS NOT NULL)),
  -- AC 2.1: balanced within +/-1 minor unit unless flagged
  CHECK (needs_review = 1 OR balance_delta_minor BETWEEN -1 AND 1),
  -- an unreadable total is always flagged, has the placeholder delta 0, and has confidence 0
  CHECK (total_minor IS NOT NULL OR (needs_review = 1 AND balance_delta_minor = 0 AND confidence = 0)),
  CHECK (price_hike_detected = 1 OR price_hike_delta_minor IS NULL)
);

CREATE TABLE line_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id   INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL CHECK (position >= 0),
  description  TEXT    NOT NULL CHECK (length(trim(description)) > 0),
  quantity     INTEGER NOT NULL DEFAULT 1 CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer'),  -- extended line total; negative = discount
  UNIQUE (receipt_id, position)
);

CREATE TABLE alerts (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_id          INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  type                TEXT    NOT NULL CHECK (type IN ('price_hike','return_window','warranty_expiry','needs_review')),
  message             TEXT    NOT NULL,
  delta_minor         INTEGER CHECK (delta_minor IS NULL OR typeof(delta_minor) = 'integer'),
  related_receipt_id  INTEGER REFERENCES receipts(id) ON DELETE SET NULL,   -- prior bill for price hikes
  due_on              TEXT    CHECK (due_on IS NULL OR date(due_on) = due_on),
  resolved_at         TEXT,
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (receipt_id, type)                      -- re-running detection cannot duplicate an alert
);

CREATE INDEX idx_receipts_merchant_date ON receipts (merchant_key, purchase_date);
CREATE INDEX idx_receipts_purchase_date ON receipts (purchase_date);
CREATE INDEX idx_receipts_return        ON receipts (return_deadline)     WHERE return_deadline IS NOT NULL;
CREATE INDEX idx_receipts_warranty      ON receipts (warranty_expires_on) WHERE warranty_expires_on IS NOT NULL;
CREATE INDEX idx_receipts_review        ON receipts (id)                  WHERE needs_review = 1;
CREATE INDEX idx_alerts_open            ON alerts (type, due_on)          WHERE resolved_at IS NULL;
-- line_items(receipt_id) is covered by the UNIQUE (receipt_id, position) index.

CREATE VIEW v_receipt_balance AS
SELECT r.id,
       r.total_minor - (COALESCE(SUM(li.amount_minor),0) + COALESCE(r.tax_minor,0) + COALESCE(r.tip_minor,0))
         AS computed_delta_minor,
       r.balance_delta_minor AS stored_delta_minor
FROM receipts r LEFT JOIN line_items li ON li.receipt_id = r.id
WHERE r.total_minor IS NOT NULL
GROUP BY r.id;
