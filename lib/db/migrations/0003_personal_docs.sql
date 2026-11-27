-- Personal Document Vault. Sensitive fields (full ID number, date of birth, address, notes, the
-- original file name) live only inside `encrypted_metadata`, an AES-256-GCM envelope produced by
-- lib/security/vaultCrypto.ts. The plaintext columns carry only what the dashboard list and the
-- expiry reminders need: a type, a title, the holder's name, a masked identifier and two dates.
-- `iv` is the base64 IV of the metadata ciphertext. The file itself is stored encrypted (stored_path).
CREATE TABLE personal_documents (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_type            TEXT    NOT NULL
                      CHECK (doc_type IN ('aadhaar','pan','passport','driving_license','insurance','certificate','other')),
  title               TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  holder_name         TEXT    CHECK (holder_name IS NULL OR length(holder_name) <= 200),
  -- Last four characters only, e.g. 'XXXX XXXX 1234'. A run of five digits can never be stored here.
  identifier_masked   TEXT    CHECK (identifier_masked IS NULL OR
                          (length(identifier_masked) <= 40 AND identifier_masked NOT GLOB '*[0-9][0-9][0-9][0-9][0-9]*')),
  encrypted_metadata  TEXT    NOT NULL CHECK (json_valid(encrypted_metadata)),
  iv                  TEXT    NOT NULL CHECK (length(iv) > 0),
  issued_on           TEXT    CHECK (issued_on IS NULL OR
                          (issued_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(issued_on) = issued_on)),
  expires_on          TEXT    CHECK (expires_on IS NULL OR
                          (expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(expires_on) = expires_on)),
  reminder_days_json  TEXT    NOT NULL DEFAULT '[90,30,7]' CHECK (json_valid(reminder_days_json)),
  stored_path         TEXT    NOT NULL,                 -- the encrypted file, never the plain one
  sha256              TEXT    NOT NULL UNIQUE           -- SHA-256 of the plain file, for duplicate detection
                      CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  needs_review        INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_personal_documents_expires_on ON personal_documents (expires_on) WHERE expires_on IS NOT NULL;
