-- Wave 3 public document contract. Existing encrypted_metadata/stored_path remain supported for
-- older local records; these columns add the canonical encrypted-payload metadata without plaintext IDs.
CREATE TABLE vault_envelopes (
  vault_id TEXT PRIMARY KEY CHECK (length(vault_id) BETWEEN 1 AND 128),
  crypto_version INTEGER NOT NULL CHECK (crypto_version = 1),
  kdf TEXT NOT NULL CHECK (kdf = 'PBKDF2-HMAC-SHA256'),
  iterations INTEGER NOT NULL CHECK (iterations BETWEEN 100000 AND 2000000),
  salt_b64 TEXT NOT NULL, wrap_iv_b64 TEXT NOT NULL, wrapped_dek_b64 TEXT NOT NULL,
  canary_iv_b64 TEXT NOT NULL, canary_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE personal_documents ADD COLUMN vault_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE personal_documents ADD COLUMN country_code TEXT NOT NULL DEFAULT 'UN';
ALTER TABLE personal_documents ADD COLUMN holder_profile TEXT NOT NULL DEFAULT 'Self' CHECK (holder_profile IN ('Self','Spouse','Child','Parent') OR holder_profile GLOB 'Custom:*');
ALTER TABLE personal_documents ADD COLUMN encrypted_payload BLOB;
ALTER TABLE personal_documents ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'application/pdf' CHECK (mime_type IN ('application/pdf','image/png','image/jpeg'));
ALTER TABLE personal_documents ADD COLUMN review_reasons TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(review_reasons));
ALTER TABLE personal_documents ADD COLUMN updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE INDEX idx_personal_documents_vault_holder ON personal_documents (vault_id, holder_profile);
CREATE INDEX idx_personal_documents_vault_expiry ON personal_documents (vault_id, expires_on) WHERE expires_on IS NOT NULL;
CREATE INDEX idx_personal_documents_vault_review ON personal_documents (vault_id, needs_review);
