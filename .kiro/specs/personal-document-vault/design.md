# Design Document

## Overview

Personal Document Vault adds an encrypted household-document lane to PaperTrail without changing the existing receipt lane. The browser owns the passphrase and all plaintext key material. The server receives only encrypted document payloads, encrypted structured fields, the public vault envelope, and the permitted expiry/list metadata needed by the dashboard and `.ics` export.

The design targets two runtimes through one domain layer:

- Local Node 22 with Next.js App Router, `better-sqlite3`, and SQLite migrations under `migrations/local/`.
- Cloudflare Workers with D1 at `papertrail.prathamup123.workers.dev`, using D1 migrations under `migrations/d1/`.

The feature is an extension of the current PaperTrail structure. Existing receipt tables, receipt extraction, receipt routes, the `scope=receipts` calendar default, sample receipt seed behavior, and the Paper Graveyard to Living Vault theme remain compatible. The current personal-document implementation that sends `X-Vault-Passphrase` to the server is replaced by public-envelope exchange and client-side canary verification.

### Non-negotiable privacy boundary

The following values exist only in browser memory during an unlocked session and are never sent to a server, written to a server log, or returned by an endpoint:

- the passphrase;
- PBKDF2 KEKs;
- plaintext AES-GCM DEKs;
- raw identifiers;
- decrypted document fields;
- decrypted file bytes;
- PDF unlock passwords.

SQLite and D1 contain encrypted payloads and the allow-listed metadata only. The server may store `identifier_masked`, but the value is limited to the last four verified identifier characters or `[REDACTED]`. `/api/ask`, `/llms.txt`, and `.ics` output never contain raw identifiers or decrypted payloads.

## Architecture

### Runtime and dependency boundaries

```mermaid
flowchart LR
  UI[Browser Personal Vault UI] -->|public metadata + encrypted blobs| API[Next.js route handlers / Worker routes]
  UI -->|crypto.subtle only| CRYPTO[Browser envelope crypto]
  UI -->|PDF password, optional| PDF[Client PDF unlock]
  API --> DOMAIN[Shared document domain interfaces]
  DOMAIN --> SQLITE[Local_SQLite_Adapter]
  DOMAIN --> D1[D1_Adapter]
  DOMAIN --> ICS[Calendar_Exporter]
  DOMAIN --> MRZ[MRZ_Parser]
  DOMAIN --> REG[Country_Registry]
```

The browser is the trust boundary for plaintext. Route handlers are transport adapters only. The domain layer accepts encrypted bytes and allow-listed metadata, never passphrases or plaintext document fields.

### Repository layout

```text
app/
  api/
    calendar.ics/route.ts                 # existing route, extended scope and holder filters
    documents/route.ts                    # metadata create/list
    documents/[id]/route.ts               # metadata update/read, no plaintext secrets
    documents/[id]/blob/route.ts          # encrypted blob retrieval
    documents/envelope/route.ts           # public envelope initialize/re-wrap
    documents/unlock/route.ts             # public envelope read; no passphrase verification
    ask/route.ts                          # receipt and metadata-only document questions
components/
  PersonalVault.tsx                       # client mode and metadata list
  VaultUnlockModal.tsx                    # passphrase entry only in browser
  VaultSessionProvider.tsx                # browser memory, timer, unload cleanup
  DocumentUpload.tsx                      # client validation, optional PDF unlock, encryption
  DocumentDownload.tsx                    # encrypted fetch and browser decryption
lib/
  extract/mrz.ts                          # TD1/TD2/TD3 parser
  countries/registry.ts                   # typed immutable declarative registry
  security/vaultCrypto.ts                 # Web Crypto envelope operations
  security/vaultSession.ts                # browser-only session state
  documents/
    domain.ts                              # shared adapter interfaces
    service.ts                             # metadata/blob orchestration
    types.ts                              # public and encrypted document types
  db/
    localDocumentAdapter.ts                # better-sqlite3 implementation
    d1DocumentAdapter.ts                   # D1 implementation
  ics/
    build.ts                               # existing receipt builder extended for documents
migrations/
  local/0005_personal_document_vault.sql
  d1/0005_personal_document_vault.sql
```

`migrations/local/` contains the full local migration chain with the same numbered schema changes as `migrations/d1/`. If the existing local project stores the baseline under `lib/db/migrations/`, the migration loader treats that directory as the local source but the design contract remains the same: local and D1 migration manifests must have identical numbered changes and normalized schema semantics.

### State transitions

```mermaid
stateDiagram-v2
  [*] --> Locked
  Locked --> Initializing: public envelope absent
  Initializing --> Unlocked: browser creates DEK and canary
  Locked --> Unlocking: passphrase entered
  Unlocking --> Unlocked: KEK unwrap + canary exact match
  Unlocking --> Locked: wrong passphrase or tampered envelope
  Unlocked --> Locked: explicit lock
  Unlocked --> Locked: 15 minutes without activity
  Unlocked --> Locked: page unload
  Unlocked --> Rewrapping: passphrase change
  Rewrapping --> Unlocked: new public envelope persisted
  Rewrapping --> Locked: persistence failure or canary mismatch
```

### Client/server component boundary

Server components may render country names, document types, holder profiles, masked identifiers, issue dates, expiry dates, reminder schedules, review flags, and countdown badges. Server components never receive the passphrase or decrypted document details as props.

Client components own:

- passphrase entry and immediate clearing of the input value;
- PBKDF2 derivation, AES-GCM unwrap, and Encrypted_Canary verification;
- inactivity tracking and unload cleanup;
- PDF unlock password entry and cleanup;
- Magic_Bytes and raw-size checks;
- encryption of structured sensitive fields and file bytes;
- decryption for detail views and downloads;
- client-side redaction of errors and diagnostics.

`VaultSessionProvider` is a client-only external store. Its server snapshot is always locked, so server rendering cannot leak an unlocked state. Existing `components/PersonalVault.tsx`, `VaultUnlockModal.tsx`, `AskBar.tsx`, and `useVaultSession.ts` are adapted to remove passphrase headers and to use the public envelope contract.

### Shared adapter contract

The domain does not depend on `better-sqlite3` or D1 types.

```ts
// lib/documents/domain.ts
export type HolderProfile = 'Self' | 'Spouse' | 'Child' | 'Parent' | `Custom:${string}`;
export type DocumentBlobMime = 'application/pdf' | 'image/png' | 'image/jpeg';

export interface PersonalDocumentMetadata {
  id: number;
  vaultId: string;
  countryCode: string;
  docType: string;
  holderProfile: HolderProfile;
  holderName: string | null;
  identifierMasked: string;
  issuedOn: string | null;
  expiresOn: string | null;
  reminderDays: number[];
  needsReview: boolean;
  reviewReasons: string[];
  createdAt: string;
  updatedAt: string;
}

export interface EncryptedDocumentInput {
  vaultId: string;
  countryCode: string;
  docType: string;
  holderProfile: HolderProfile;
  holderName: string | null;
  identifierMasked: string;
  encryptedPayload: Uint8Array;
  iv: Uint8Array;
  mimeType: DocumentBlobMime;
  issuedOn: string | null;
  expiresOn: string | null;
  reminderDays: number[];
  needsReview: boolean;
  reviewReasons: string[];
}

export interface PublicVaultEnvelope {
  vaultId: string;
  cryptoVersion: 1;
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: 600_000;
  saltB64: string;       // 16 random bytes
  wrapIvB64: string;     // 12 random bytes
  wrappedDekB64: string; // AES-GCM ciphertext + 16-byte tag
  canaryIvB64: string;   // 12 random bytes
  canaryB64: string;     // encrypted exact canary + 16-byte tag
  createdAt: string;
  updatedAt: string;
}

export interface DocumentCalendarFilter {
  scope: 'all' | 'receipts' | 'documents';
  holderProfile?: HolderProfile;
  from?: string;
}

export interface PersonalDocumentAdapter {
  getEnvelope(vaultId: string): Promise<PublicVaultEnvelope | null>;
  putEnvelope(envelope: PublicVaultEnvelope): Promise<void>;
  listMetadata(filter: { holderProfile?: HolderProfile }): Promise<PersonalDocumentMetadata[]>;
  getMetadata(id: number): Promise<PersonalDocumentMetadata | null>;
  insertDocument(input: EncryptedDocumentInput): Promise<PersonalDocumentMetadata>;
  updateDocumentMetadata(id: number, patch: Partial<Pick<EncryptedDocumentInput, 'holderProfile' | 'holderName' | 'issuedOn' | 'expiresOn' | 'reminderDays' | 'needsReview' | 'reviewReasons'>>): Promise<void>;
  getEncryptedBlob(id: number): Promise<{ encryptedPayload: Uint8Array; iv: Uint8Array; mimeType: DocumentBlobMime } | null>;
}
```

`HolderProfile` is validated before storage. Custom labels are normalized to trimmed Unicode strings with a maximum length defined by the schema; custom labels are not authentication identities.

## Components and Interfaces

### Web Crypto envelope flow

`lib/security/vaultCrypto.ts` is isomorphic to Node 22 Web Crypto and Cloudflare Workers Web Crypto. It uses `globalThis.crypto.subtle`, `TextEncoder`, and typed `ArrayBuffer`/`Uint8Array` values. It does not use Node-only `crypto.createCipheriv`, filesystem APIs, or third-party key storage.

```ts
export const PBKDF2_ITERATIONS = 600_000;
export const VAULT_SALT_BYTES = 16;
export const AES_GCM_KEY_BITS = 256;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;
export const CANARY = 'PAPERTRAIL_VAULT_OK' as const;

export interface DerivedVaultKeys {
  kek: CryptoKey;
  dek: CryptoKey;
}

export async function deriveKek(
  passphrase: string,
  salt: Uint8Array,
): Promise<CryptoKey>;

export async function createVaultEnvelope(
  passphrase: string,
  vaultId: string,
  now: string,
): Promise<{ envelope: PublicVaultEnvelope; dek: CryptoKey }>;

export async function verifyAndUnwrapEnvelope(
  passphrase: string,
  envelope: PublicVaultEnvelope,
): Promise<CryptoKey>; // rejects if canary plaintext is not exactly CANARY

export async function encryptPayload(
  dek: CryptoKey,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array }>;

export async function decryptPayload(
  dek: CryptoKey,
  ciphertext: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array>; // rejects on wrong key, wrong AAD, altered IV, or altered tag

export async function rewrapDek(
  oldPassphrase: string,
  newPassphrase: string,
  envelope: PublicVaultEnvelope,
  now: string,
): Promise<PublicVaultEnvelope>; // decrypts canary, unwraps same DEK, wraps same DEK again
```

Envelope details:

1. `createVaultEnvelope` generates a random 32-byte AES-GCM DEK and a random 16-byte PBKDF2 salt.
2. `deriveKek` imports the UTF-8 passphrase as a non-extractable PBKDF2 base key and derives an AES-GCM 256-bit KEK with exactly 600,000 iterations and `SHA-256`.
3. The DEK is exported only inside browser memory long enough to wrap it with a random 12-byte wrapping IV. The stored wrapped value is AES-GCM ciphertext plus its 16-byte tag.
4. The browser encrypts the exact UTF-8 bytes of `PAPERTRAIL_VAULT_OK` with the DEK and a separate random 12-byte canary IV. The canary is authenticated with AAD containing `vaultId`, `cryptoVersion`, and the literal label `canary`.
5. Every document payload is encrypted with the same DEK and a fresh 12-byte document IV. AAD contains `vaultId`, document id when available, MIME type, and crypto version. The server never needs to interpret AAD.
6. Passphrase change verifies the old envelope locally, unwraps the existing DEK, derives the new KEK with a new 16-byte salt, and writes only a new wrapped DEK, wrap IV, salt, and canary. Existing document ciphertext and document IVs are not touched.
7. `verifyAndUnwrapEnvelope` decrypts the canary and compares the decoded UTF-8 string by exact equality. Authentication failure and any canary mismatch produce the same `WrongPassphraseError` to avoid an oracle.

The public envelope is persisted through `POST /api/documents/envelope`. That route accepts only `PublicVaultEnvelope`, validates lengths, base64, version, iteration count, and vault id, and never accepts a passphrase. The `GET /api/documents/unlock` route returns the public envelope or `{ initialized: false }`; it does not verify a passphrase.

### Sensitive payload format

The browser serializes the original file and sensitive fields into a versioned binary payload before encryption. A deterministic JSON header precedes the file bytes, or an equivalent canonical CBOR encoding may be used if it preserves the same interface.

```ts
export interface SensitiveDocumentPayload {
  version: 1;
  originalFilename: string | null;
  mimeType: DocumentBlobMime;
  rawIdentifier: string | null;
  dateOfBirth: string | null;
  address: string | null;
  notes: string | null;
  mrz: MrzResult | null;
  countryFields: Record<string, string | null>;
  fileBytes: Uint8Array;
}
```

The payload is never returned by an API. `encrypted_payload` contains the encrypted serialized payload and `iv` contains the corresponding IV. The server stores only the ciphertext.

### File validation and optional PDF unlocking

`lib/documents/fileValidation.ts` exposes:

```ts
export const MAX_RAW_UPLOAD_BYTES = 1_468_006;

export type SupportedDocumentFile = {
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
};

export function detectMagicType(bytes: Uint8Array): SupportedDocumentFile['mimeType'] | null;
export function validateRawUpload(bytes: Uint8Array):
  | { ok: true; mimeType: SupportedDocumentFile['mimeType'] }
  | { ok: false; reason: 'unsupported_type' | 'too_large' | 'empty_file' };
```

Magic signatures are `%PDF-`, `89 50 4E 47 0D 0A 1A 0A`, and `FF D8 FF`. A declared filename or MIME type cannot override a missing or mismatched signature. The browser validates the raw size before optional PDF unlock and again immediately before encryption. At the maximum raw size, AES-GCM adds exactly 12 IV bytes and 16 tag bytes, so the encrypted file portion is 1,468,034 bytes, below the 2 MiB D1 row limit. The encrypted structured header is kept in the same size budget and the route rejects any serialized payload that would exceed the row constraint.

An optional client PDF unlock adapter has this boundary:

```ts
export interface PdfUnlocker {
  unlock(bytes: Uint8Array, password: string): Promise<Uint8Array>;
}
```

The password input, unlock call, and resulting plaintext PDF bytes exist only in browser memory. The adapter is never imported by a server component or route handler. Failed PDF passwords return a user-safe error without echoing the password.

### MRZ parser

`lib/extract/mrz.ts` is a pure TypeScript module. It accepts normalized strings and an explicit reference date so parsing does not depend on the server clock.

```ts
export type MrzFormat = 'TD1' | 'TD2' | 'TD3';
export type MrzOrientation = 'horizontal' | 'portrait' | 'unknown';
export type MrzSex = 'M' | 'F' | 'X' | null;
export type MrzDocumentType = 'passport' | 'identity_card' | 'other' | null;

export interface MrzCheckResults {
  documentNumber: boolean | null;
  birthDate: boolean | null;
  expiryDate: boolean | null;
  composite: boolean | null;
}

export interface MrzResult {
  format: MrzFormat | null;
  orientation: MrzOrientation;
  documentCode: string | null;
  documentType: MrzDocumentType;
  documentNumber: string | null;
  issuingState: string | null;
  nationality: string | null;
  holderName: string | null;
  dateOfBirth: string | null;
  sex: MrzSex;
  dateOfExpiry: string | null;
  optionalData: string | null;
  checkDigits: MrzCheckResults;
  reviewReasons: Array<'invalid_length' | 'invalid_character' | 'invalid_check_digit' | 'ambiguous_orientation' | 'missing_field' | 'invalid_date'>;
}

export interface MrzParseOptions {
  referenceDate: string; // YYYY-MM-DD, supplied by caller
  orientation?: 'horizontal' | 'portrait' | 'auto';
}

export function parseMrz(input: string | string[], options: MrzParseOptions): MrzResult;
export function icao731CheckDigit(value: string): number;
export function validateIcao731(value: string, checkDigit: string): boolean;
export function normalizePortraitMrz(input: string | string[]): string[] | null;
```

The parser supports only the exact line lengths 3×30, 2×36, and 2×44 after filler normalization. Allowed characters are A–Z, digits, and `<`; spaces are converted to filler only when line structure makes the transformation unambiguous. A missing field remains null.

#### MRZ layouts

Positions below are zero-based and inclusive ranges.

| Format | Line | Fields |
|---|---:|---|
| TD1 | 1 (30) | `0-1` document code, `2-4` issuing state, `5-13` document number, `14` document-number check, `15-29` optional data |
| TD1 | 2 (30) | `0-5` birth date, `6` birth check, `7` sex, `8-13` expiry date, `14` expiry check, `15-17` nationality, `18-28` optional data, `29` composite check |
| TD1 | 3 (30) | `0-29` holder name |
| TD2 | 1 (36) | `0-1` document code, `2-4` issuing state, `5-13` document number, `14` document-number check, `15-35` optional data |
| TD2 | 2 (36) | `0-5` birth date, `6` birth check, `7` sex, `8-13` expiry date, `14` expiry check, `15-17` nationality, `18-34` optional data, `35` composite check |
| TD3 | 1 (44) | `0-1` document code, `2-4` issuing state, `5-13` document number, `14` document-number check, `15-43` optional data |
| TD3 | 2 (44) | `0-5` birth date, `6` birth check, `7` sex, `8-13` expiry date, `14` expiry check, `15-17` nationality, `18-42` optional data, `43` composite check |

The composite input is the concatenation of the document number and its check digit, the optional data from line 1, birth date and check digit, expiry date and check digit, and optional data from line 2, in the exact order required by the selected format. The 7-3-1 weights repeat over the input. Character values are `0-9` for digits, `A-Z` as 10-35, and `<` as 0. Check digits are modulo 10.

Date handling is deterministic and requires `referenceDate`. For a birth date, the parser chooses the candidate in the current or previous century that is not later than `referenceDate`; for an expiry date, the parser chooses the earliest candidate not earlier than `referenceDate - 20 years`. An impossible calendar date is null and reviewable. This century resolution is a date interpretation rule, not a guessed missing value. The parser does not infer missing digits or dates.

Portrait normalization transposes or rotates candidate lines only when the transformed candidate has an exact supported line-count/line-length shape, valid filler and character distribution, recognizable document code, and a consistent check-digit structure. If two or more transformations satisfy the evidence, the parser returns ambiguous fields as null with `ambiguous_orientation`.

### Declarative country registry

`lib/countries/registry.ts` contains immutable data and pure validators.

```ts
export type ChecksumAlgorithm =
  | 'luhn'
  | 'verhoeff'
  | 'modulo-11'
  | 'icao-7-3-1'
  | 'spanish-dni-nie'
  | 'dutch-11-proef';

export interface IdentifierRule {
  normalize: (input: string) => string;
  pattern: RegExp;
  minLength: number;
  maxLength: number;
  checksum: ChecksumAlgorithm | null;
  applies: boolean;
  validate: (normalized: string) => boolean;
}

export interface CountryDocSpec {
  countryCode: string;
  docType: 'passport' | 'national_id' | 'tax_id' | 'driver_license' | 'residence_permit';
  displayName: string;
  availability: 'issued' | 'not_universal' | 'unavailable';
  identifier: IdentifierRule | null;
  mrzFormats: readonly MrzFormat[];
}

export function registerCountry(spec: CountryDocSpec): void;
export function getCountryDocSpec(countryCode: string, docType: CountryDocSpec['docType']): CountryDocSpec | null;
export function listCountryCodes(): readonly string[];
export function listCountryDocSpecs(countryCode: string): readonly CountryDocSpec[];
export function normalizeAndValidateIdentifier(
  countryCode: string,
  docType: CountryDocSpec['docType'],
  raw: string,
): { normalized: string; masked: string } | { normalized: null; masked: string; review: true };
```

The registry is initialized once from frozen declarations and returns deep-frozen copies or readonly views. `registerCountry` rejects a duplicate country code/document type pair. Parser code depends only on the `CountryDocSpec` interface and does not contain country-specific branches.

The initial registry contains exactly these country codes:

| Code | Declarative specifications included | Explicit availability note |
|---|---|---|
| IN | passport, national_id, tax_id, driver_license, residence_permit | Indian Aadhaar is represented as national ID; PAN as tax ID; no universal claim is made for every state-issued licence format |
| US | passport, tax_id, driver_license, residence_permit | No universal national ID specification is registered |
| GB | passport, tax_id, driver_license, residence_permit | No universal national ID specification is registered |
| CA | passport, tax_id, driver_license, residence_permit | No universal national ID specification is registered |
| AU | passport, tax_id, driver_license, residence_permit | No universal national ID specification is registered |
| DE | passport, national_id, tax_id, driver_license, residence_permit | Rules are declared for German identity card, tax ID, and residence permit shapes |
| FR | passport, national_id, tax_id, driver_license, residence_permit | Rules are declared for French national identity card and tax ID shapes |
| AE | passport, national_id, tax_id, driver_license, residence_permit | Emirates ID is represented as national ID; country-specific issuance scope is explicit |
| SG | passport, national_id, tax_id, driver_license, residence_permit | NRIC/FIN and tax identifier rules are declared where applicable |
| JP | passport, national_id, tax_id, driver_license, residence_permit | My Number is represented as tax ID; licence rules are declared as applicable |
| KR | passport, national_id, tax_id, driver_license, residence_permit | Resident registration and tax identifier rules are declared separately |
| NL | passport, national_id, tax_id, driver_license, residence_permit | Dutch 11-proef applies only to declared applicable identifiers |
| BR | passport, national_id, tax_id, driver_license, residence_permit | CPF is represented as tax ID; no universal claim is made for a single national ID format |
| MX | passport, national_id, tax_id, driver_license, residence_permit | CURP/RFC rules are declared as applicable identifier specifications |
| ZA | passport, national_id, tax_id, driver_license, residence_permit | Rules are declared by document type without universal licence-format claims |
| SA | passport, national_id, tax_id, driver_license, residence_permit | National ID and residence permit rules are distinct |
| IT | passport, national_id, tax_id, driver_license, residence_permit | Codice fiscale is represented as tax ID |
| ES | passport, national_id, tax_id, driver_license, residence_permit | Spanish DNI/NIE validator applies only to declared DNI/NIE specs |
| CH | passport, national_id, tax_id, driver_license, residence_permit | Rules are declared for available Swiss document shapes |
| NZ | passport, tax_id, driver_license, residence_permit | No universal national ID specification is registered |
| MY | passport, national_id, tax_id, driver_license, residence_permit | MyKad and tax identifier rules are declared separately |
| ID | passport, national_id, tax_id, driver_license, residence_permit | NIK and NPWP rules are declared separately |

The table describes registry categories, not a claim that every listed category is universally issued in every jurisdiction. Entries with no reliable universal format use `availability: 'not_universal'` or `availability: 'unavailable'` and a null identifier rule. The registry includes pure implementations for Luhn, Verhoeff, Modulo-11, ICAO 7-3-1, Spanish DNI/NIE, and Dutch 11-proef. Each country entry declares its own normalization, permitted characters, length, and validator applicability.

### Personal document service and routes

The document service accepts only encrypted inputs.

```ts
export async function createPersonalDocument(
  adapter: PersonalDocumentAdapter,
  input: EncryptedDocumentInput,
): Promise<PersonalDocumentMetadata>;

export async function listPersonalDocuments(
  adapter: PersonalDocumentAdapter,
  holderProfile?: HolderProfile,
): Promise<PersonalDocumentMetadata[]>;

export async function getEncryptedPersonalDocument(
  adapter: PersonalDocumentAdapter,
  id: number,
): Promise<{ encryptedPayload: Uint8Array; iv: Uint8Array; mimeType: DocumentBlobMime } | null>;
```

#### `GET /api/documents/unlock`

Returns `{ initialized: false }` or the public `PublicVaultEnvelope`. It accepts no body, headers, or query parameter containing a secret.

#### `POST /api/documents/envelope`

Accepts a validated `PublicVaultEnvelope` for initial creation or passphrase re-wrap. The route never receives the old or new passphrase. It rejects unexpected fields and all secret-bearing headers.

#### `GET /api/documents`

Accepts optional `holder` query filter. Returns public `PersonalDocumentMetadata[]` only. It never returns `encrypted_payload`, decrypted fields, or any key material.

#### `POST /api/documents`

Accepts JSON containing base64 ciphertext, base64 IV, MIME type, allow-listed metadata, review reasons, and the vault id. It rejects raw file fields, raw identifiers, passphrases, KEKs, plaintext DEKs, and PDF passwords. The route enforces the encrypted payload size limit and verifies `identifier_masked` contains no run of five digits.

#### `GET /api/documents/[id]/blob`

Returns `{ encryptedPayloadB64, ivB64, mimeType }` with `Cache-Control: no-store`. It does not decrypt the blob.

#### `POST /api/documents/[id]/lock`

No server state is required. The browser lock operation is local and clears the Vault_Session. The route is not used for secret destruction because the server never holds the secrets.

#### `POST /api/documents/[id]/rewrap`

Not used for passphrase changes. The browser derives and stores a complete new public envelope through `POST /api/documents/envelope`.

### Ask and machine-readable output

`/api/ask` retains the existing receipt answer path. A document question is recognized by `Document_Ask` intent. The browser sends the question and, if unlocked, a short-lived opaque client capability derived from the verified session, not a passphrase or key. The server may answer from public expiry metadata only. The server cannot verify a passphrase and cannot reveal encrypted content. If the question requires decrypted details, the browser answers locally from a decrypted in-memory record or returns a locked response.

`/llms.txt` describes the public document list and calendar contracts but excludes identifiers beyond `identifier_masked`, file content, raw fields, and all key material. Any generated response is passed through a forbidden-token projection check before being returned.

## Data Models

### Public vault envelope table

A single row per `vault_id` holds the public envelope. No passphrase-derived value is stored in plaintext except the wrapped DEK and encrypted canary.

```sql
CREATE TABLE vault_envelopes (
  vault_id        TEXT PRIMARY KEY CHECK (length(vault_id) BETWEEN 1 AND 100),
  crypto_version  INTEGER NOT NULL CHECK (crypto_version = 1),
  kdf_algorithm   TEXT NOT NULL CHECK (kdf_algorithm = 'PBKDF2-HMAC-SHA256'),
  kdf_iterations  INTEGER NOT NULL CHECK (kdf_iterations = 600000),
  kdf_salt        BLOB NOT NULL CHECK (length(kdf_salt) = 16),
  wrap_iv         BLOB NOT NULL CHECK (length(wrap_iv) = 12),
  wrapped_dek    BLOB NOT NULL CHECK (length(wrapped_dek) >= 16),
  canary_iv       BLOB NOT NULL CHECK (length(canary_iv) = 12),
  encrypted_canary BLOB NOT NULL CHECK (length(encrypted_canary) >= 16),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK (length(created_at) > 0 AND length(updated_at) > 0)
);
```

The D1 version uses `BLOB` with the same constraints. The local adapter binds `Uint8Array` as Buffer-compatible SQLite blobs. Base64 is transport-only; adapters store bytes.

### Personal document table

The new migration creates the following canonical shape. Existing personal-document rows are migrated only when their fields can be mapped without exposing their plaintext sensitive values. Rows that cannot be safely migrated become reviewable records with encrypted payload required before download.

```sql
CREATE TABLE personal_documents (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  vault_id            TEXT NOT NULL REFERENCES vault_envelopes(vault_id),
  country_code        TEXT NOT NULL CHECK (length(country_code) = 2 AND country_code = upper(country_code)),
  doc_type            TEXT NOT NULL,
  holder_profile      TEXT NOT NULL CHECK (length(trim(holder_profile)) BETWEEN 1 AND 100),
  holder_name         TEXT CHECK (holder_name IS NULL OR length(holder_name) <= 200),
  identifier_masked   TEXT NOT NULL CHECK (
    identifier_masked = '[REDACTED]' OR
    (length(identifier_masked) BETWEEN 1 AND 40 AND identifier_masked NOT GLOB '*[0-9][0-9][0-9][0-9][0-9]*')
  ),
  encrypted_payload   BLOB NOT NULL CHECK (length(encrypted_payload) >= 16),
  iv                  BLOB NOT NULL CHECK (length(iv) = 12),
  mime_type           TEXT NOT NULL CHECK (mime_type IN ('application/pdf','image/png','image/jpeg')),
  issued_on           TEXT CHECK (issued_on IS NULL OR (issued_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(issued_on) = issued_on)),
  expires_on          TEXT CHECK (expires_on IS NULL OR (expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(expires_on) = expires_on)),
  reminder_days_json  TEXT NOT NULL DEFAULT '[90,30,7]' CHECK (json_valid(reminder_days_json)),
  needs_review        INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  review_reasons_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(review_reasons_json)),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE INDEX idx_personal_documents_expiry
  ON personal_documents(expires_on) WHERE expires_on IS NOT NULL;
CREATE INDEX idx_personal_documents_holder
  ON personal_documents(holder_profile);
CREATE INDEX idx_personal_documents_vault_expiry
  ON personal_documents(vault_id, expires_on) WHERE expires_on IS NOT NULL;
```

Raw identifiers, dates of birth, addresses, notes, original filenames, MRZ details, extraction provenance, and original file bytes are absent from plaintext columns. `holder_name` is allow-listed metadata requested by the feature; if holder name is considered sensitive by the client, the client may set it null and retain the full value inside the encrypted payload.

### Migration parity

The design defines:

- `migrations/local/0005_personal_document_vault.sql` for Node 22 SQLite.
- `migrations/d1/0005_personal_document_vault.sql` for Cloudflare D1.

Both files contain the same logical operations: create `vault_envelopes`, rebuild or migrate `personal_documents` to the canonical shape, add the three indexes, preserve existing valid receipt data, and set the migration version. SQLite-specific syntax is limited to the local adapter’s migration runner; D1 syntax uses the D1-supported equivalent. A migration parity test normalizes table names, column names, nullability, defaults, checks, foreign keys, and indexes before comparing the two files’ resulting schemas.

The old server-side `encrypted_metadata` and `stored_path` columns are not used by new requests. A migration may retain them temporarily only as quarantined legacy columns until every row has an encrypted payload and the legacy values have been removed. No migration copies a raw identifier into a new plaintext column.

### Calendar data model

```ts
export interface DocumentIcsEvent {
  uid: string;
  date: string;
  summary: string;
  description: string;
  alarms: readonly { daysBefore: number }[];
}

export function buildDocumentCalendarEvents(
  rows: readonly PersonalDocumentMetadata[],
  from: string | null,
): DocumentIcsEvent[];
```

`/api/calendar.ics` parses `scope` as `all`, `receipts`, or `documents`; omission remains `receipts`. `holder` filters document events by exact normalized `holder_profile`. For each document event and each configured day offset `d`, the ICS builder emits:

```text
BEGIN:VALARM
ACTION:DISPLAY
DESCRIPTION:PaperTrail document expiry reminder
TRIGGER:-P{d}D
END:VALARM
```

The event summary contains document type and holder profile. The description contains expiry date and `identifier_masked`, never the raw identifier. The existing receipt alarm parameter remains supported for receipt events; `alarm=none` suppresses alarms for both scopes when explicitly supplied, while the document schedule controls document alarms when no suppression is requested.

## Correctness Properties

The prework classified schema shape, UI rendering, deployment startup, and external D1 behavior as example, integration, or smoke tests. Redundant properties were consolidated: canary acceptance and wrong-passphrase rejection share one envelope property; session cleanup covers both explicit lock and unload; calendar safe projection covers both allowed fields and the absence of secrets; default reminder handling is tested once and reused by calendar tests.

### Property 1: Secret-free server projections

For all generated secret-bearing document records and all public projections, route responses, ask responses, calendar descriptions, logs, and `/llms.txt` output contain no passphrase, KEK, plaintext DEK, Raw_Identifier, decrypted Sensitive_Payload, PDF password, or raw document blob, and contain only the allow-listed metadata where a projection is permitted.

**Validates: Requirements 1.2, 1.3, 8.7, 8.8, 10.2, 10.3, 10.4**

### Property 2: Inactivity lock boundary

For any generated sequence of browser activity timestamps, the Vault_Session remains unlocked before 15 minutes of Inactivity and enters Vault_Lock at or after exactly 15 minutes without qualifying activity.

**Validates: Requirements 1.4, 9.4**

### Property 3: Lock and unload cleanup

For all generated populated Vault_Session values, explicit lock and unload cleanup leave no passphrase, KEK, plaintext DEK, decrypted file bytes, or decrypted structured fields in the session state.

**Validates: Requirements 1.5, 9.5**

### Property 4: Envelope canary round trip

For any generated valid passphrase and vault id, creating an envelope and verifying the same envelope with the same passphrase unwraps a DEK and decrypts bytes equal exactly to `PAPERTRAIL_VAULT_OK`; for any different passphrase, verification rejects without revealing whether the failure came from key derivation, unwrap, authentication, or canary comparison.

**Validates: Requirements 2.1, 2.3, 2.4, 2.5**

### Property 5: Re-wrap preserves document ciphertext

For any valid envelope and any generated encrypted document payload, changing the passphrase changes only public envelope wrapping fields and preserves every document ciphertext and document IV while the new passphrase unwraps the same DEK and decrypts the original payload.

**Validates: Requirements 2.6, 9.6**

### Property 6: Magic-byte and size validation

For any byte sequence with a valid PDF, PNG, or JPEG Magic_Bytes signature and raw length at most 1,468,006 bytes, validation accepts the declared supported type; for any unsupported signature or raw length greater than 1,468,006 bytes, validation rejects before encryption or persistence.

**Validates: Requirements 3.1, 3.2, 3.3, 11.5**

### Property 7: ICAO check-digit correctness

For any generated valid TD1, TD2, or TD3 field payload, ICAO 7-3-1 validation accepts the document-number, birth-date, expiry-date, and applicable composite check digits; changing any one checked digit causes the affected validation result to fail.

**Validates: Requirements 4.1, 4.2, 4.3, 11.1**

### Property 8: MRZ parse round trip

For any generated valid TD1, TD2, or TD3 record with supported characters, formatting the record into its exact MRZ layout and parsing it with an explicit reference date returns the same document code, document number, issuing state, nationality, holder name, sex, optional data, format, and valid ISO dates.

**Validates: Requirements 4.1, 4.6, 4.8, 11.1**

### Property 9: Portrait normalization preserves supported MRZ meaning

For any generated valid horizontal TD1, TD2, or TD3 record, a supported portrait transformation with unique structural evidence parses to equivalent fields, while any ambiguous or structurally unsupported transformation returns null for affected fields and includes a review reason.

**Validates: Requirements 4.4, 4.5, 4.7, 11.2**

### Property 10: Country validator soundness and masking

For any registered country/document specification and any identifier accepted by the declared normalization, character, length, applicability, and checksum rules, normalization returns a valid normalized identifier and an Identifier_Masked value containing at most the last four characters; for any invalid identifier, the raw result is null, a review flag is present, and no more than a safe mask is retained.

**Validates: Requirements 5.5, 5.6, 5.10, 11.3**

### Property 11: Registry immutability and uniqueness

For any sequence of registry reads and attempted mutations, read results remain unchanged and duplicate country/document registrations are rejected without changing the initial set of exactly 22 country codes.

**Validates: Requirements 5.2, 5.7, 5.8**

### Property 12: Holder-independent single-key envelope

For any generated set of documents assigned to Self, Spouse, Child, Parent, or custom holder labels, every document envelope decrypts with the same vault DEK while holder metadata remains the only profile distinction and no profile-specific key is created.

**Validates: Requirements 6.5, 6.6**

### Property 13: Adapter contract equivalence

For any generated sequence of valid domain operations, the Local_SQLite_Adapter and D1_Adapter return equivalent normalized metadata, encrypted blob bytes, filtering results, and expiry queries when initialized from equivalent schemas.

**Validates: Requirements 7.2, 7.3, 7.7, 11.6, 11.7**

### Property 14: Calendar scope and holder filtering

For any generated receipt events, personal-document events, and holder filters, `scope=receipts` returns the existing receipt set, `scope=documents` returns only matching document events, and `scope=all` returns the normalized union of both sets.

**Validates: Requirements 8.1, 8.2, 8.3, 8.4**

### Property 15: Multi-stage expiry alarms

For any generated valid expiry date and unique reminder schedule, the document calendar event contains exactly one VALARM for each configured day offset, each trigger is the corresponding negative day offset, and no raw identifier or decrypted field appears in the serialized event.

**Validates: Requirements 8.5, 8.6, 8.7, 8.8, 11.5**

### Property 16: Metadata-only document questions

For any generated personal-document metadata set and Document_Ask query, an unlocked query returns only permitted document type, holder, expiry, reminder, and masked-identifier information, while a locked or unverified query returns no document-specific details.

**Validates: Requirements 10.2, 10.3**

### Property 17: Test diagnostics redact secrets

For all generated test fixtures containing passphrases, Raw_Identifier values, decrypted Sensitive_Payload values, or raw Document_Blob values, captured logs, thrown assertion messages, serialized diagnostics, and failure reports contain none of those values.

**Validates: Requirements 11.9, 11.10**

Correctness-property tests use fast-check with at least 100 runs per property in the focused suite and `FC_RUNS=500` in the repository’s full CI command. Each property test uses the tag format `Feature: personal-document-vault, Property N: <property text>`.

## Error Handling

- **Wrong passphrase or tampered envelope:** The browser reports a generic unlock failure and remains locked. The server does not learn whether PBKDF2, unwrap, authentication, or canary comparison failed.
- **Malformed public envelope:** The envelope route returns `400 invalid_envelope`, does not persist partial fields, and logs only a request correlation id without payload values.
- **Unsupported or oversized file:** The client rejects the file before encryption. If a route receives an invalid encrypted payload, the route returns `422 invalid_document_blob` and does not write a row.
- **Bad Magic_Bytes:** The file is rejected as `unsupported_type`; a filename extension cannot bypass this result.
- **Encrypted PDF unlock failure:** The browser shows a generic password or PDF unlock error, clears the PDF password input, and does not upload or log the password.
- **MRZ invalidity:** The parser returns null for affected fields, records a review reason, and never promotes an unverified identifier to plaintext metadata.
- **Country validator failure:** The registry returns a reviewable null raw identifier and an Identifier_Masked value only when safe last-four characters are verified.
- **Ambiguous portrait orientation:** The parser does not choose one candidate. It returns reviewable null fields and retains only the original encrypted payload for later user review.
- **Database constraint or adapter failure:** The service returns `500 internal_error` without including SQL, ciphertext, metadata secrets, or identifiers in the response or log.
- **Migration mismatch:** Startup or migration validation fails closed with a migration error before accepting document writes. Existing receipt tables remain untouched.
- **Calendar invalid filter:** Invalid `scope`, malformed `holder`, or invalid date filters return `400 invalid_calendar_filter`. The default scope remains `receipts`.
- **Ask while locked:** The server returns a locked response without indicating the presence, count, identifier, or expiry of a personal document. Receipt questions continue using the existing receipt answer behavior.
- **Download failure:** The server returns encrypted bytes or a not-found response only. Browser decryption errors clear decrypted state and show a generic download error.

All error paths use structured error codes and a request id. Error messages and logs are checked against forbidden secret values before emission.

## Testing Strategy

### Pure unit and property tests

Vitest tests cover:

- ICAO 7-3-1 character values, weights, check digits, composite inputs, TD1/TD2/TD3 layouts, exact field offsets, date conversion, invalid dates, missing fields, and portrait transformations.
- Luhn, Verhoeff, Modulo-11, Spanish DNI/NIE, Dutch 11-proef, and country-specific normalization and length/character rules for all 22 country codes.
- PBKDF2 parameter enforcement, 16-byte salts, 256-bit AES-GCM keys, exact canary plaintext, wrong-passphrase rejection, payload round trips, AAD failures, and DEK re-wrap invariants.
- Magic-byte recognition, exact raw upload boundaries, encrypted payload size accounting, identifier masking, reminder defaults, inactivity timers, and calendar alarm generation.

Fast-check properties run at least 100 iterations in focused tests. The full repository suite uses `FC_RUNS=500 vitest --run --coverage`, consistent with existing PaperTrail conventions.

### Node 22 integration tests

Node 22 tests use an isolated SQLite database and the Local_SQLite_Adapter. They apply the complete local migration chain, verify the `personal_documents` and `vault_envelopes` schema, exercise envelope and encrypted-blob persistence, list and holder filters, route contracts, receipt-calendar regression behavior, and migration rollback/failure handling. Tests use `crypto.subtle` rather than Node-only crypto APIs.

### Cloudflare Workers/D1 integration tests

Workers-compatible tests run the same adapter contract suite against a D1 binding or a D1-compatible test fixture. Tests verify that D1 stores `BLOB` ciphertext, enforces the exact size boundary, applies the D1 migration chain, serves `papertrail.prathamup123.workers.dev` route shapes, and preserves the same normalized domain results as local SQLite.

### Migration parity tests

A parity harness applies `migrations/local/` to SQLite and `migrations/d1/` to D1, introspects tables, columns, defaults, checks, foreign keys, and indexes, normalizes dialect-only syntax, and compares the resulting schema. The parity test fails if a personal-document field, encryption constraint, reminder default, or holder index differs.

### Browser/UI tests

Component tests cover locked and unlocked dashboard states, country selection, holder filtering, optional PDF password entry, passphrase modal behavior, lock cleanup, client-only download decryption, and the absence of `X-Vault-Passphrase` or equivalent secret-bearing request headers. UI tests use concrete examples and snapshots rather than property tests for layout and rendering.

### Logging and fixture safety

A test log sink captures all warnings, errors, request diagnostics, and assertion messages. A forbidden-value matcher checks that passphrases, Raw_Identifier values, decrypted Sensitive_Payload values, PDF passwords, and raw Document_Blob bytes never appear. Test fixtures use generated values or encrypted byte arrays and redact values before serialization. Failure reproduction includes only fast-check seeds and paths, never secret inputs.

No test logs, snapshots, fixtures, HTTP traces, coverage reports, or error messages may contain passphrases, raw identifiers, decrypted payloads, or raw document blobs.
