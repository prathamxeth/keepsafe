-- Receipt originals stored in D1 when no VAULT_BUCKET (R2) binding is configured.
-- D1 BLOBs are limited to 2 MB per row; typical text and PDF receipts fit within this.
-- When VAULT_BUCKET is present, R2 is preferred and this table remains empty.
CREATE TABLE vault_blobs (
  storage_key TEXT NOT NULL PRIMARY KEY,
  mime_type   TEXT NOT NULL,
  bytes       BLOB NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
