# Requirements Document

## Introduction

Personal Document Vault extends PaperTrail with a single household vault for passports, national IDs, tax IDs, driver’s licences or licenses, residence permits, and other personal documents. The feature extracts supported identifiers from document text and ICAO machine-readable zones, encrypts sensitive document content in the browser, stores encrypted blobs and non-sensitive expiry metadata in local SQLite or Cloudflare D1, and provides expiry reminders through the existing dashboard and calendar export.

The feature preserves PaperTrail’s local-first receipt behavior while treating Cloudflare Workers and D1 at `papertrail.prathamup123.workers.dev` as a live deployment target. The local SQLite adapter and the D1 adapter expose the same domain interfaces. The feature does not create separate household accounts: Self, Spouse, Child, Parent, and custom holder labels all use one vault master key.

## Glossary

- **System**: The PaperTrail application, including the browser UI, Next.js route handlers, local SQLite adapter, D1 adapter, document extraction modules, calendar exporter, and existing receipt features.
- **Personal_Vault**: The single household collection of encrypted personal documents and non-sensitive expiry metadata.
- **Vault_Session**: Browser memory containing the active passphrase-derived KEK, unwrapped DEK, canary verification state, and inactivity timer state.
- **Master_Key**: The random 256-bit AES-GCM DEK that encrypts personal-document payloads and is wrapped by a passphrase-derived KEK.
- **KEK**: A key-encryption key derived from the user passphrase with PBKDF2-HMAC-SHA256 using 600,000 iterations and a random 16-byte salt.
- **DEK**: A random 256-bit AES-GCM document-encryption key generated for the Personal_Vault.
- **Envelope_Encryption**: The design in which the DEK encrypts document payloads and the passphrase-derived KEK wraps the DEK.
- **Encrypted_Canary**: A locally verifiable AES-GCM ciphertext whose plaintext is exactly `PAPERTRAIL_VAULT_OK` and whose successful decryption verifies the passphrase-derived KEK.
- **Sensitive_Payload**: The encrypted document bytes and encrypted structured fields such as raw identifiers, dates of birth, addresses, notes, original filenames, and document-specific extraction details.
- **Non_Sensitive_Metadata**: Plaintext metadata permitted by this specification: `country_code`, `doc_type`, `holder_profile`, `issued_on`, `expires_on`, `reminder_days_json`, and an `identifier_masked` placeholder.
- **Holder_Profile**: A local label from Self, Spouse, Child, Parent, or a custom label. Holder profiles do not create accounts or keys.
- **Raw_Identifier**: A full government, tax, licence, passport, permit, or other identifier before masking.
- **Identifier_Masked**: A display-safe value containing only the last four identifier characters when four characters are available, or `[REDACTED]` otherwise.
- **MRZ**: An ICAO Doc 9303 machine-readable zone.
- **TD1**, **TD2**, **TD3**: ICAO MRZ formats with dimensions 3×30, 2×36, and 2×44 characters respectively.
- **Portrait_Normalization**: Orientation normalization for vertical or portrait ICAO layouts performed only when MRZ structural evidence supports the transformation.
- **CountryDocSpec**: An immutable declarative specification describing a country, document type, identifier shape, normalization rules, and applicable validators.
- **Country_Registry**: The typed registry of supported country and document specifications.
- **Magic_Bytes**: File-signature bytes used to identify PDF, PNG, or JPEG content independently of filename and declared MIME type.
- **Document_Blob**: The encrypted bytes stored for one personal document, including the encrypted file payload and its AES-GCM IV and authentication tag.
- **Local_SQLite_Adapter**: The Node 22 adapter backed by local SQLite and the PaperTrail local migration set.
- **D1_Adapter**: The Cloudflare Workers adapter backed by Cloudflare D1 and the PaperTrail D1 migration set.
- **Calendar_Exporter**: The `.ics` generator used by receipt and personal-document expiry reminders.
- **Vault_Lock**: The state in which browser key material and decrypted document data are cleared.
- **Inactivity**: The period since the last qualifying vault interaction, measured in browser memory by the Vault_Session.
- **Review_Flag**: A stored indicator that one or more required values were unreadable, structurally invalid, or ambiguous.
- **Document_Ask**: A question about personal documents answered only from permitted metadata and only while the browser has verified the vault key.

## Requirements

### Requirement 1: Zero-Knowledge Browser Boundary

**User Story:** As a privacy-conscious household user, I want the passphrase and decrypted personal documents to remain in my browser, so that the server cannot decrypt the Personal_Vault.

#### Acceptance Criteria

1. THE Vault_Session SHALL hold the passphrase strictly in browser memory and SHALL use `crypto.subtle` for key operations.
2. THE System SHALL keep passphrases, KEKs, plaintext DEKs, raw identifiers, decrypted Sensitive_Payload values, and raw document blobs outside server requests, server logs, SQLite plaintext columns, D1 plaintext columns, `/api/ask` responses, and `/llms.txt` output.
3. WHEN the browser sends a Personal_Vault request, THE browser client SHALL send only encrypted blobs, encrypted metadata, permitted Non_Sensitive_Metadata, or an operation result that does not contain passphrase or plaintext key material.
4. WHEN 15 minutes have elapsed since the last qualifying Vault_Session interaction, THE browser client SHALL enter Vault_Lock and clear passphrase, KEK, plaintext DEK, encrypted-document plaintext, and decrypted structured fields from browser memory.
5. WHEN the browser page unloads or the browser session is explicitly locked, THE browser client SHALL clear passphrase, KEK, plaintext DEK, encrypted-document plaintext, and decrypted structured fields from browser memory.
6. IF a request attempts to transmit a passphrase, KEK, plaintext DEK, Raw_Identifier, decrypted Sensitive_Payload, or raw document blob to a server endpoint, THEN THE browser client SHALL reject the request before transmission.

### Requirement 2: Envelope Encryption and Passphrase Lifecycle

**User Story:** As a vault owner, I want one passphrase to protect all household documents without re-encrypting every document when the passphrase changes, so that key management remains practical and private.

#### Acceptance Criteria

1. WHEN a Personal_Vault is initialized, THE browser client SHALL derive a KEK with PBKDF2-HMAC-SHA256, 600,000 iterations, and a random 16-byte salt.
2. WHEN a Personal_Vault is initialized, THE browser client SHALL generate a random 256-bit AES-GCM DEK.
3. WHEN a Personal_Vault is initialized, THE browser client SHALL wrap the DEK with the KEK and SHALL store the wrapped DEK, the salt, the wrapping IV, and authenticated metadata needed for client-side unwrap.
4. WHEN a Personal_Vault is initialized, THE browser client SHALL encrypt exactly `PAPERTRAIL_VAULT_OK` as the Encrypted_Canary and SHALL use successful client-side canary decryption to verify a passphrase.
5. WHEN a user unlocks a Personal_Vault, THE browser client SHALL unwrap the DEK locally and SHALL accept the passphrase only when the Encrypted_Canary decrypts to exactly `PAPERTRAIL_VAULT_OK`.
6. WHEN a user changes a Personal_Vault passphrase, THE browser client SHALL derive a new KEK, re-wrap the existing DEK, and preserve every Document_Blob byte, document IV, document authentication tag, and document ciphertext.
7. THE System SHALL use Web Crypto APIs available in Node 22 and Cloudflare Workers for digest, PBKDF2 import and derivation, AES-GCM key generation, AES-GCM encryption, AES-GCM decryption, AES-GCM wrapping, and AES-GCM unwrapping.
8. THE System SHALL keep passphrases, KEKs, and plaintext DEKs on the browser side and SHALL prevent passphrases, KEKs, and plaintext DEKs from crossing the server boundary.

### Requirement 3: Supported Files, Unlocking, and Upload Limits

**User Story:** As a document owner, I want to add supported identity files safely, including password-protected government PDFs, so that the vault accepts real documents without exposing file passwords.

#### Acceptance Criteria

1. WHEN a user selects or uploads a file, THE browser client SHALL accept only PDF, PNG, and JPEG content identified by Magic_Bytes.
2. WHEN a file does not contain a valid PDF, PNG, or JPEG Magic_Bytes signature, THE System SHALL reject the file before encryption or persistence and SHALL set a Review_Flag reason of `unsupported_type`.
3. WHEN a raw upload exceeds exactly 1,468,006 bytes, THE System SHALL reject the upload before encryption or persistence.
4. THE System SHALL limit raw upload size to exactly 1,468,006 bytes so that ciphertext plus a 12-byte IV and 16-byte AES-GCM authentication tag remains below Cloudflare D1’s 2 MB single-row BLOB limit.
5. WHEN an encrypted government PDF requires a password, THE browser client SHALL optionally unlock the PDF before vault encryption and SHALL discard the PDF password after the unlock operation.
6. THE browser client SHALL never send or log a PDF password.
7. WHEN an upload passes Magic_Bytes and size validation, THE browser client SHALL encrypt the file bytes before sending the Document_Blob to the server.

### Requirement 4: ICAO MRZ Parsing

**User Story:** As a document owner, I want standard ICAO machine-readable zones parsed accurately in landscape and portrait layouts, so that supported identity documents receive reliable metadata without invented fields.

#### Acceptance Criteria

1. WHEN MRZ text is supplied, THE MRZ_Parser SHALL parse TD1 as 3 lines of 30 characters, TD2 as 2 lines of 36 characters, and TD3 as 2 lines of 44 characters.
2. WHEN an MRZ field has a valid ICAO 7-3-1 check digit, THE MRZ_Parser SHALL return the field value and SHALL validate document number, birth date, expiry date, and the applicable composite check digit.
3. WHEN an MRZ field has an invalid ICAO 7-3-1 check digit, THE MRZ_Parser SHALL return the field as null, set a Review_Flag, and preserve no unverified Raw_Identifier in plaintext output.
4. WHEN MRZ lines are horizontal or vertical/portrait, THE MRZ_Parser SHALL normalize line orientation only when TD1, TD2, or TD3 structural evidence supports the transformation.
5. IF line orientation lacks sufficient structural evidence for a TD1, TD2, or TD3 interpretation, THEN THE MRZ_Parser SHALL return null for affected fields and set a Review_Flag.
6. THE MRZ_Parser SHALL return exact fields for document type, document number, issuing state, nationality, holder name, date of birth, sex, date of expiry, optional data, format, line orientation, field check results, and review reasons.
7. THE MRZ_Parser SHALL represent unreadable or missing fields as null and SHALL set a Review_Flag for missing required fields, invalid check digits, ambiguous orientation, or structurally incomplete input.
8. THE MRZ_Parser SHALL parse MRZ dates into ISO calendar dates using the ICAO two-digit-year rule defined by the design, SHALL preserve the raw two-digit values only inside the encrypted Sensitive_Payload when needed, and SHALL never guess a missing date.

### Requirement 5: Declarative Country Registry

**User Story:** As a maintainer, I want country and document validation rules declared as data, so that new countries can be added without changing MRZ parser code.

#### Acceptance Criteria

1. THE Country_Registry SHALL expose typed `CountryDocSpec` values and a `registerCountry()` operation for future country additions.
2. THE Country_Registry SHALL cover exactly these 22 country codes: `IN`, `US`, `GB`, `CA`, `AU`, `DE`, `FR`, `AE`, `SG`, `JP`, `KR`, `NL`, `BR`, `MX`, `ZA`, `SA`, `IT`, `ES`, `CH`, `NZ`, `MY`, and `ID`.
3. THE Country_Registry SHALL include passport, national ID, tax ID, driver’s licence/license, and residence permit specifications where applicable for each country.
4. WHEN a country does not universally issue a document type, THE Country_Registry SHALL represent the document type as unavailable or omit the document type rather than claim universal issuance.
5. THE Country_Registry SHALL define Luhn, Verhoeff, Modulo-11, ICAO 7-3-1, Spanish DNI/NIE, and Dutch 11-proef checksum validators.
6. THE Country_Registry SHALL define identifier normalization, length and character constraints, and validator applicability for every registered country/document specification.
7. THE Country_Registry SHALL reject duplicate country registrations and duplicate country/document registrations.
8. THE Country_Registry SHALL expose immutable read results so callers cannot mutate registered specifications at read time.
9. THE Country_Registry SHALL allow future country registration without changes to MRZ_Parser source code.
10. WHEN a country-specific identifier fails its declared normalization, shape, length, character, or applicable checksum rule, THE System SHALL return null for the Raw_Identifier, set a Review_Flag, and retain only Identifier_Masked when four verified characters are available.

### Requirement 6: Personal Document Records and Household Profiles

**User Story:** As a household user, I want personal documents grouped by local holder labels and expiry metadata, so that one vault can manage documents for the whole household.

#### Acceptance Criteria

1. THE System SHALL store a `personal_documents` record with `country_code`, `doc_type`, `holder_profile`, `holder_name`, `identifier_masked`, `encrypted_payload`, `iv`, `issued_on`, `expires_on`, `reminder_days_json`, envelope metadata, and timestamps.
2. THE System SHALL default `reminder_days_json` to exactly `[90,30,7]` when no reminder schedule is supplied.
3. THE System SHALL store only an Identifier_Masked value containing the last four characters or `[REDACTED]` when fewer than four verified last characters are available.
4. THE System SHALL keep Raw_Identifier values and decrypted Document_Blob values out of SQLite and D1 plaintext columns.
5. THE System SHALL support `Self`, `Spouse`, `Child`, `Parent`, and custom Holder_Profile labels.
6. THE System SHALL use one Master_Key for every Holder_Profile and SHALL not create separate household accounts or profile-specific keys.
7. WHEN an extracted field is unreadable, ambiguous, or invalid, THE System SHALL store null for that field, set a Review_Flag, and preserve the available encrypted payload without inventing a value.
8. THE System SHALL preserve existing receipt records, receipt extraction behavior, receipt calendar behavior, and the three steering-required sample receipt categories while adding personal document records.

### Requirement 7: Local SQLite and Cloudflare D1 Deployment Parity

**User Story:** As an operator, I want the Personal_Vault to work offline and at the live Cloudflare deployment, so that local development and production use the same domain behavior.

#### Acceptance Criteria

1. THE System SHALL support Cloudflare Workers and D1 as a live deployment target at `papertrail.prathamup123.workers.dev`.
2. THE Local_SQLite_Adapter SHALL use local Node 22 SQLite, and THE D1_Adapter SHALL use Workers D1.
3. THE Local_SQLite_Adapter and D1_Adapter SHALL implement the same domain interfaces for personal document records, encrypted blob storage, expiry queries, holder filtering, and calendar input.
4. THE System SHALL keep `migrations/local/` and `migrations/d1/` synchronized by migration number, schema semantics, constraints, indexes, and defaults.
5. WHEN a migration is applied to local SQLite or D1, THE migration SHALL create the same `personal_documents` columns, constraints, indexes, and default reminder schedule in both adapters.
6. THE System SHALL run local migrations under Node 22 and D1 migrations under Cloudflare Workers/D1 without requiring an external database service for local operation.
7. THE System SHALL store only encrypted Document_Blob bytes and permitted Non_Sensitive_Metadata in either adapter.

### Requirement 8: Calendar Export and Expiry Reminders

**User Story:** As a household user, I want expiry reminders for all personal documents without changing existing receipt calendar behavior, so that upcoming renewals are visible in one calendar.

#### Acceptance Criteria

1. THE Calendar_Exporter SHALL accept `scope=all|receipts|documents` and `holder=...` on `/api/calendar.ics`.
2. WHEN `scope=receipts` is selected or omitted, THE Calendar_Exporter SHALL preserve existing receipt calendar behavior.
3. WHEN `scope=documents` is selected, THE Calendar_Exporter SHALL export personal-document expiry events matching the requested holder filter.
4. WHEN `scope=all` is selected, THE Calendar_Exporter SHALL export both existing receipt events and matching personal-document expiry events.
5. WHEN a personal document has an expiry date and a reminder schedule, THE Calendar_Exporter SHALL create a multi-stage VALARM for each configured day offset before `expires_on`.
6. WHEN a personal document has no configured reminder schedule, THE Calendar_Exporter SHALL use `[90,30,7]` and SHALL not infer a different schedule.
7. THE Calendar_Exporter SHALL include only document type, holder profile, expiry date, reminder state, and Identifier_Masked in personal-document calendar output.
8. THE Calendar_Exporter SHALL exclude raw identifiers, decrypted payloads, passphrases, KEKs, plaintext DEKs, and raw document blobs from `.ics` output.

### Requirement 9: Personal Vault User Interface

**User Story:** As a household user, I want a clear Personal Vault mode in the existing dashboard, so that I can unlock, filter, upload, review, and download personal documents without confusing them with receipts.

#### Acceptance Criteria

1. THE Web_UI SHALL add Personal Vault mode to the existing dashboard while preserving the Paper Graveyard to Living Vault dark theme and existing receipt mode.
2. THE Web_UI SHALL provide a country selector and a Holder_Profile filter for Personal_Vault records.
3. THE Web_UI SHALL provide an optional client-only PDF unlock password field for encrypted government PDFs.
4. THE Web_UI SHALL provide a passphrase modal that initializes or unlocks the Vault_Session and displays the 15-minute inactivity auto-lock state.
5. WHEN a user locks the Personal_Vault, THE Web_UI SHALL remove decrypted values and key material from client state and SHALL display the locked state.
6. WHEN a user changes the Personal_Vault passphrase, THE Web_UI SHALL perform DEK re-wrapping without re-encrypting Document_Blob values.
7. WHEN a user downloads a personal document, THE Web_UI SHALL request the encrypted blob, decrypt it in browser memory, and initiate the download without sending plaintext document bytes to the server.
8. THE Web_UI SHALL keep server components responsible for permitted metadata and expiry lists, and SHALL keep client components responsible for passphrase entry, key operations, inactivity tracking, PDF unlocking, decryption, and plaintext rendering.

### Requirement 10: Route Contracts and Exposure Controls

**User Story:** As a privacy-conscious user, I want every Personal_Vault route to enforce the same data boundary, so that search and machine-readable endpoints cannot reveal raw identifiers.

#### Acceptance Criteria

1. THE System SHALL provide route contracts for personal document creation, metadata listing, encrypted blob retrieval, client-side unlock state, lock state, passphrase change, and download preparation without accepting or returning passphrases, KEKs, or plaintext DEKs.
2. WHEN `/api/ask` receives a Document_Ask, THE System SHALL return only permitted document metadata and expiry information after the browser has verified the vault key, or a locked response without document contents.
3. THE `/api/ask` route SHALL never return Raw_Identifier values, decrypted Sensitive_Payload values, raw document blobs, passphrases, KEKs, or plaintext DEKs.
4. THE `/llms.txt` route SHALL describe personal-document capabilities without including Raw_Identifier values, decrypted Sensitive_Payload values, raw document blobs, passphrases, KEKs, or plaintext DEKs.
5. IF a route receives a passphrase, KEK, plaintext DEK, Raw_Identifier, decrypted Sensitive_Payload, or raw document blob in a request field or header, THEN THE System SHALL reject the request with a non-success response and SHALL not log the rejected secret.
6. THE System SHALL remove or replace any existing server-side passphrase verification flow so that passphrase verification occurs through the Encrypted_Canary in browser memory.

### Requirement 11: Verification and Test Coverage

**User Story:** As a maintainer, I want automated tests to verify privacy, parsing, encryption, storage, calendar, and deployment parity, so that future changes do not weaken the Personal_Vault.

#### Acceptance Criteria

1. THE Vitest suite SHALL include fast-check properties for ICAO 7-3-1 check digits, document-number/date/composite validation, and TD1, TD2, and TD3 parsing.
2. THE Vitest suite SHALL include a fast-check property for Portrait_Normalization that accepts supported vertical layouts only when structural evidence is sufficient and returns reviewable null fields otherwise.
3. THE Vitest suite SHALL include fast-check properties covering all 22 Country_Registry country codes and every registered applicable country validator.
4. THE Vitest suite SHALL include fast-check properties for PBKDF2/AES-GCM encryption round trips, wrong-passphrase rejection, Encrypted_Canary verification, and DEK re-wrap without Document_Blob re-encryption.
5. THE Vitest suite SHALL include fast-check properties or boundary examples for Magic_Bytes validation, the exact 1,468,006-byte size cap, 15-minute Vault_Lock behavior, and `.ics` multi-stage VALARM generation.
6. THE Vitest suite SHALL include Node 22 integration tests for the Local_SQLite_Adapter, local migrations, route contracts, and encrypted blob lifecycle.
7. THE Vitest suite SHALL include Cloudflare Workers/D1 integration tests for the D1_Adapter, D1 migrations, route contracts, and encrypted blob lifecycle.
8. THE Vitest suite SHALL include migration parity tests that compare local and D1 schema semantics, columns, defaults, constraints, and indexes.
9. THE test suite SHALL verify that tests do not log passphrases, Raw_Identifier values, decrypted Sensitive_Payload values, or raw Document_Blob values.
10. WHEN any test fixture contains a passphrase, Raw_Identifier, decrypted Sensitive_Payload, or raw Document_Blob, THE test fixture SHALL keep the value in test memory or encrypted fixture storage and SHALL redact the value from assertion messages and diagnostics.
