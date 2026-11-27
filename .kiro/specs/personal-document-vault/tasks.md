# Implementation Plan: Personal Document Vault

## Overview

Implement the approved Personal Document Vault design as a TypeScript strict-mode extension of PaperTrail. The implementation keeps the existing receipt lane intact, uses browser-only plaintext key material, supports local SQLite and Cloudflare D1 through one domain contract, and verifies the privacy and parsing invariants with Vitest and fast-check.

Implementation proceeds through a runtime prerequisite and six sequential feature waves. No task in a wave depends on code planned for a later wave. Tasks are intentionally scoped so one implementation sub-agent can complete each task without leaving an unintegrated component.

## Tasks

## Wave 0: Runtime prerequisite

- [x] 0.1 Standardize the repository on Node `v22.23.5`
  - Update `.nvmrc` to contain exactly `22.23.5` and add an exact compatible `engines.node` entry in `package.json`.
  - Create `scripts/verify-node-version.mjs` that exits non-zero unless `node --version` is exactly `v22.23.5`; add a package script that invokes it without starting a watcher.
  - Add `test/unit/runtime/node-version.test.ts` for the version-check helper or command contract, and document that `better-sqlite3` work must not begin until this task passes.
  - _Design: Overview > runtime targets; Architecture > Runtime and dependency boundaries; Testing Strategy > Node 22 integration tests._
  - _Requirements: 7.2, 7.6, 11.6_

- [x] 0.2 Checkpoint - verify the runtime before native SQLite work
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Architecture > Runtime and dependency boundaries._
  - _Requirements: 7.2, 7.6, 11.6_

## Wave 1: Crypto & Zero-Knowledge Key Lifecycle

- [x] 1.1 Replace the legacy passphrase encryption with portable Web Crypto envelope primitives
  - Rewrite `lib/security/vaultCrypto.ts` around `globalThis.crypto.subtle`, `TextEncoder`, and `Uint8Array`, with no Node-only cipher, filesystem, or key-storage dependency.
  - Export the design constants and types for PBKDF2-HMAC-SHA256 with exactly `600_000` iterations, a random 16-byte salt, a random 256-bit AES-GCM DEK, 12-byte IVs, 16-byte tags, and the exact canary `PAPERTRAIL_VAULT_OK`.
  - Implement `deriveKek`, `createVaultEnvelope`, `verifyAndUnwrapEnvelope`, `encryptPayload`, `decryptPayload`, and `rewrapDek`; use authenticated AAD and normalize all unwrap, authentication, and canary failures to one generic wrong-passphrase error.
  - Update `lib/documents/types.ts` with the public envelope and encrypted payload contracts so only wrapped key material, ciphertext, IVs, and allow-listed metadata can cross the server boundary.
  - Ensure passphrase changes generate a new salt and wrapping fields while preserving the same DEK and every document ciphertext and document IV.
  - _Design: Components and Interfaces > Web Crypto envelope flow; Components and Interfaces > Sensitive payload format; Error Handling > Wrong passphrase or tampered envelope._
  - _Requirements: 1.1, 1.2, 1.3, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_

- [x] 1.2 Implement browser-memory key lifecycle and inactivity cleanup
  - Update `lib/security/vaultSession.ts` so the session stores the passphrase, KEK, plaintext DEK, decrypted payload bytes, and decrypted fields only in memory and exposes locked, unlocking, unlocked, rewrapping, and locked-again transitions.
  - Create or update `components/VaultSessionProvider.tsx` and `components/useVaultSession.ts` as a client-only external store whose server snapshot is always locked.
  - Enforce the exact 15-minute inactivity boundary, reset it only for qualifying interactions, and clear all secret and decrypted values on explicit lock, `pagehide`/unload, failed unlock, and failed rewrap.
  - _Design: State transitions; Client/server component boundary; Components and Interfaces > Web Crypto envelope flow._
  - _Requirements: 1.1, 1.4, 1.5, 2.8, 9.4, 9.5_

- [x] 1.3 Add strict secret-boundary and diagnostic redaction tests
  - Create `lib/security/secretBoundary.ts` for rejecting secret-bearing request fields and headers before `fetch`, and for producing request-safe error/log projections without passphrases, KEKs, plaintext DEKs, raw identifiers, decrypted payloads, PDF passwords, or raw blobs.
  - Create `test/unit/security/vaultCrypto.test.ts`, `test/unit/security/vaultSession.test.ts`, and `test/unit/security/secretBoundary.test.ts` covering Node 22 Web Crypto, tamper and wrong-passphrase behavior, 15-minute locking, unload cleanup, request rejection before transmission, and no-log/no-server-passphrase behavior.
  - Keep all fixtures in memory or encrypted form and redact assertion diagnostics before serialization.
  - _Design: Non-negotiable privacy boundary; Components and Interfaces > Client/server component boundary; Error Handling > Wrong passphrase or tampered envelope; Testing Strategy > Logging and fixture safety._
  - _Requirements: 1.2, 1.4, 1.5, 1.6, 2.5, 2.7, 2.8, 9.4, 9.5, 11.9, 11.10_

- [x] 1.4 Checkpoint - verify portable crypto and lifecycle behavior
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Components and Interfaces > Web Crypto envelope flow; State transitions; Testing Strategy > Pure unit and property tests._
  - _Requirements: 1.1, 1.2, 1.4, 1.5, 2.1, 2.5, 2.6, 11.9, 11.10_

## Wave 2: ICAO MRZ & 22-Country Registry

- [-] 2.1 Implement the TD1, TD2, and TD3 MRZ parser
  - Create or replace `lib/extract/mrz.ts` with the exact public types and pure functions from the design for TD1 (3x30), TD2 (2x36), and TD3 (2x44).
  - Implement ICAO 7-3-1 character values, repeating weights, document-number/date/composite checks, deterministic two-digit date resolution using the supplied reference date, exact field offsets, allowed-character validation, and null-plus-review behavior for unreadable or invalid fields.
  - Implement `normalizePortraitMrz` so transposition/rotation is accepted only with unique structural evidence; ambiguous or unsupported orientation returns affected fields as null with `ambiguous_orientation`.
  - _Design: Components and Interfaces > MRZ parser; MRZ layouts; Error Handling > MRZ invalidity and ambiguous portrait orientation._
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

- [ ] 2.2 Implement the immutable declarative registry for all 22 country codes
  - Create or replace `lib/countries/registry.ts` with typed immutable `CountryDocSpec`, `IdentifierRule`, `registerCountry`, lookup, listing, and normalization APIs.
  - Declare exactly `IN`, `US`, `GB`, `CA`, `AU`, `DE`, `FR`, `AE`, `SG`, `JP`, `KR`, `NL`, `BR`, `MX`, `ZA`, `SA`, `IT`, `ES`, `CH`, `NZ`, `MY`, and `ID`, with passport, national ID, tax ID, driver’s licence/license, and residence-permit entries where applicable and explicit `not_universal`/`unavailable` states where a universal format is not claimed.
  - Implement pure Luhn, Verhoeff, Modulo-11, ICAO 7-3-1, Spanish DNI/NIE, and Dutch 11-proef validators, plus declared normalization, patterns, length bounds, character constraints, and applicability for every registered specification.
  - Reject duplicate country and country/document registrations, return immutable read results, and keep MRZ code independent of country-specific branches.
  - _Design: Components and Interfaces > Declarative country registry; Error Handling > Country validator failure._
  - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10_

- [ ] 2.3 Add deterministic MRZ example coverage
  - Create `test/unit/extract/mrz.test.ts` with known-valid TD1, TD2, and TD3 layouts, exact field offsets, each applicable check digit, composite failures, invalid dates, missing fields, portrait transformations, ambiguous transformations, and no invented values.
  - Assert that invalid identifiers never become plaintext output and that every review reason is stable and serializable.
  - _Design: Components and Interfaces > MRZ parser; Testing Strategy > Pure unit and property tests._
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_

- [ ] 2.4 Add registry example coverage for country declarations and validators
  - Create `test/unit/countries/registry.test.ts` covering the exact 22-code set, availability semantics, immutable reads, duplicate rejection, masking, normalization, length/character failures, and every checksum algorithm with representative valid and invalid examples.
  - _Design: Components and Interfaces > Declarative country registry; Testing Strategy > Pure unit and property tests._
  - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10_

- [ ] 2.5 Checkpoint - verify MRZ and registry behavior
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Components and Interfaces > MRZ parser; Components and Interfaces > Declarative country registry; Testing Strategy > Pure unit and property tests._
  - _Requirements: 4.1, 4.2, 4.4, 4.7, 5.2, 5.5, 5.7, 5.10, 11.1, 11.2, 11.3_

## Wave 3: Local SQLite & Cloudflare D1 Migrations + API Routes

- [ ] 3.1 Define shared document domain types, payload serialization, and file validation
  - Create or update `lib/documents/domain.ts`, `lib/documents/types.ts`, `lib/documents/payload.ts`, and `lib/documents/fileValidation.ts` with the shared adapter interfaces, `HolderProfile` normalization, `SensitiveDocumentPayload` serialization, `DocumentBlobMime`, and allow-listed public metadata.
  - Enforce PDF/PNG/JPEG Magic_Bytes independently of filename or declared MIME type, reject empty or unsupported files before encryption, enforce the exact raw limit `MAX_RAW_UPLOAD_BYTES = 1_468_006`, and calculate the encrypted payload budget including the 12-byte IV and 16-byte tag.
  - Keep raw identifiers, date of birth, addresses, notes, original filenames, MRZ details, and original bytes inside the browser-encrypted payload only; keep `identifier_masked` to verified last four characters or `[REDACTED]`.
  - _Design: Components and Interfaces > Sensitive payload format; Components and Interfaces > File validation and optional PDF unlocking; Shared adapter contract; Data Models > Personal document table._
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6, 6.1, 6.3, 6.4, 6.5, 6.7, 7.3, 7.7_

- [ ] 3.2 Create synchronized local SQLite and D1 migration chains
  - Add or reconcile `migrations/local/0005_personal_document_vault.sql` and `migrations/d1/0005_personal_document_vault.sql` so both create `vault_envelopes`, canonical `personal_documents`, the three expiry/holder indexes, exact constraints, JSON defaults, and foreign keys without copying plaintext identifiers.
  - Update `lib/db/migrate.ts`, `lib/db/cloudMigrations.ts`, and any migration manifest/loader needed to apply the same numbered logical change to Node SQLite and D1 while preserving existing receipt tables and the current local baseline under `lib/db/migrations/` where the repository still uses it.
  - Include migration failure-closed behavior and explicit protection against a schema that is missing encrypted payload, IV, MIME, reminder, holder, review, or envelope constraints.
  - _Design: Data Models > Public vault envelope table; Data Models > Personal document table; Data Models > Migration parity._
  - _Requirements: 6.1, 6.4, 6.7, 7.2, 7.4, 7.5, 7.6_

- [ ] 3.3 Implement local and D1 adapters behind one domain contract
  - Create or update `lib/db/localDocumentAdapter.ts`, `lib/db/d1DocumentAdapter.ts`, `lib/documents/store.ts`, and `lib/documents/service.ts` to implement envelope persistence, metadata listing, holder filtering, encrypted blob insertion/retrieval, expiry queries, and calendar input with identical normalized results.
  - Use `better-sqlite3` only through the Node 22 local adapter, use Workers D1 bindings only through the D1 adapter, bind all values, store ciphertext/IV bytes as BLOBs, apply `[90,30,7]` when no reminder schedule is supplied, and never expose raw or decrypted fields.
  - Preserve receipt queries, seed behavior, and existing local-first receipt persistence.
  - _Design: Shared adapter contract; Data Models > Migration parity; Personal document service and routes._
  - _Requirements: 6.1, 6.2, 6.3, 6.5, 6.6, 6.8, 7.1, 7.2, 7.3, 7.6, 7.7_

- [ ] 3.4 Implement encrypted document, envelope, unlock, and blob API contracts
  - Update `app/api/documents/route.ts`, `app/api/documents/[id]/route.ts`, and `app/api/documents/[id]/blob/route.ts`; add or update `app/api/documents/envelope/route.ts` and `app/api/documents/unlock/route.ts`; and update `lib/api/documents.ts` as the transport layer.
  - `GET /api/documents` returns only allow-listed metadata and supports exact `holder`; `POST /api/documents` accepts only base64 ciphertext, base64 IV, MIME, vault id, masked identifier, dates, reminders, holder, and review metadata; the envelope route validates version, base64, lengths, KDF parameters, and vault id; unlock returns only the public envelope or `{ initialized: false }`; blob retrieval returns encrypted bytes with `Cache-Control: no-store`.
  - Reject unexpected secret-bearing fields/headers, raw file bytes, raw identifiers, PDF passwords, passphrases, KEKs, and plaintext DEKs before persistence, return structured safe errors, and enforce the encrypted row-size limit.
  - _Design: Personal document service and routes; `GET /api/documents/unlock`; `POST /api/documents/envelope`; `GET/POST /api/documents`; `GET /api/documents/[id]/blob`; Error Handling > Malformed public envelope and unsupported or oversized file._
  - _Requirements: 1.2, 1.3, 1.6, 3.2, 3.3, 3.4, 3.6, 6.1, 6.3, 6.4, 6.7, 7.1, 7.3, 7.7, 10.1, 10.5, 10.6_

- [ ] 3.5 Add required Node 22 and offline D1-compatible integration verification
  - Create `test/integration/documents-local.test.ts` using an isolated Node 22 SQLite database and the local migration chain; verify envelope and encrypted-blob persistence, holder filtering, default reminders, size/magic-byte rejection, constraints, receipt preservation, and route response shapes.
  - Create `test/integration/documents-d1.test.ts` and `test/helpers/d1Fixture.ts` using a local D1-compatible fixture or Workers test binding when available; when no D1 binding, credentials, or external network are available, run the same contract against the local fixture and report the external deployment check as unavailable rather than failing the required local suite.
  - Keep these tests secret-free in logs and assert that the two adapters return equivalent metadata and ciphertext bytes.
  - _Design: Testing Strategy > Node 22 integration tests; Testing Strategy > Cloudflare Workers/D1 integration tests; Testing Strategy > Migration parity tests._
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 6.1, 6.3, 6.4, 6.7, 7.2, 7.3, 7.5, 7.6, 7.7, 11.6, 11.7, 11.8_

- [ ] 3.6 Checkpoint - verify storage and API contracts
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Data Models > Migration parity; Personal document service and routes; Testing Strategy > Node 22 integration tests._
  - _Requirements: 3.1, 3.2, 3.3, 6.1, 6.3, 7.2, 7.3, 7.4, 7.5, 7.7, 10.1, 10.5, 11.6, 11.7, 11.8_

## Wave 4: Multi-Stage `.ics` Reminders & Redacted `/api/ask` Guardrails

- [ ] 4.1 Extend calendar generation for document scopes, holders, and multi-stage alarms
  - Update `lib/ics/build.ts`, `lib/documents/calendar.ts`, `lib/documents/service.ts`, and `app/api/calendar.ics/route.ts` to parse `scope=all|receipts|documents`, preserve omitted `scope` as `receipts`, and apply an exact normalized `holder` filter to document events.
  - Generate one document event per expiry date with exactly one `VALARM` per configured reminder offset, `TRIGGER:-P{d}D`, the default `[90,30,7]` when absent, and `alarm=none` suppression without changing receipt behavior.
  - Project only document type, holder profile, expiry date, reminder state, and `identifier_masked`; preserve receipt calendar output and headers for `scope=receipts`.
  - _Design: Data Models > Calendar data model; Components and Interfaces > Personal document service and routes; Error Handling > Calendar invalid filter._
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 6.3_

- [ ] 4.2 Add metadata-only Document_Ask and `/llms.txt` redaction guardrails
  - Update `app/api/ask/route.ts`, `lib/ask/answer.ts`, `lib/ask/verify.ts`, `lib/documents/ask.ts`, and `app/llms.txt/route.ts` to recognize document questions, require a verified short-lived opaque client capability for unlocked metadata answers, and return a locked response without document-specific details when unavailable.
  - Remove any `X-Vault-Passphrase` or equivalent server verification flow; reject secret-bearing request fields and headers before parsing or logging; apply a forbidden-token projection check to ask answers and `/llms.txt` output.
  - Keep existing receipt Ask behavior intact and allow only document type, holder, expiry, reminder, review state, and masked identifier in document answers and machine-readable descriptions.
  - _Design: Ask and machine-readable output; Personal document service and routes; Non-negotiable privacy boundary; Error Handling > Ask while locked._
  - _Requirements: 1.2, 1.3, 1.6, 6.4, 8.7, 8.8, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

- [ ] 4.3 Add calendar and ask guardrail integration tests
  - Create `test/integration/document-calendar.test.ts` for omitted/explicit scopes, holder filtering, expiry date filtering, default and custom multi-stage alarms, `alarm=none`, receipt regression, safe projections, and invalid filters.
  - Create `test/integration/document-ask.test.ts` and `test/unit/ask/redaction.test.ts` for unlocked metadata answers, locked responses, secret-bearing request rejection, `/llms.txt` forbidden-token checks, no `X-Vault-Passphrase`, and redacted logs/errors.
  - _Design: Testing Strategy > Pure unit and property tests; Testing Strategy > Logging and fixture safety; Data Models > Calendar data model._
  - _Requirements: 1.2, 1.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.7, 8.8, 10.2, 10.3, 10.4, 10.5, 10.6, 11.9, 11.10_

- [ ] 4.4 Checkpoint - verify calendar and ask exposure controls
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Data Models > Calendar data model; Ask and machine-readable output; Testing Strategy > Logging and fixture safety._
  - _Requirements: 1.2, 1.6, 8.1, 8.5, 8.7, 8.8, 10.2, 10.3, 10.4, 10.5, 11.9, 11.10_

## Wave 5: Personal Vault UI & Client-Side Encrypted Upload/Unlock Flow

- [ ] 5.1 Complete Personal Vault mode, selectors, and receipt-safe dashboard integration
  - Update `app/page.tsx`, `components/DashboardTabs.tsx`, `components/PersonalVault.tsx`, `components/VaultSummary.tsx`, `components/labels.ts`, and `app/globals.css` to keep the existing Paper Graveyard to Living Vault dark theme while separating receipt and Personal Vault modes.
  - Add country and document-type selectors backed by `lib/countries/registry.ts`, holder filters for Self, Spouse, Child, Parent, and normalized custom labels, expiry countdown badges, review states, and masked identifiers without passing decrypted data through server components.
  - Preserve existing receipt rendering, seed behavior, receipt calendar links, and dashboard refresh behavior.
  - _Design: Client/server component boundary; Repository layout; Non-negotiable privacy boundary._
  - _Requirements: 6.5, 6.8, 8.2, 9.1, 9.2, 9.5, 10.1_

- [ ] 5.2 Rebuild the unlock modal and session UX around the public envelope
  - Update `components/VaultUnlockModal.tsx`, `components/VaultSessionProvider.tsx`, `components/useVaultSession.ts`, and `lib/security/vaultSession.ts` so initialization creates a public envelope in the browser, unlocking fetches only the public envelope, and verification happens through local canary decryption.
  - Add the passphrase-change flow that re-wraps the existing DEK only, immediately clears input values, displays the 15-minute countdown/auto-lock state, and visibly returns the UI to locked state after explicit lock, inactivity, unload, or failure.
  - Ensure no passphrase, key, or decrypted value is placed in props, URL state, localStorage, sessionStorage, request headers, or logs.
  - _Design: State transitions; Client/server component boundary; Components and Interfaces > Web Crypto envelope flow._
  - _Requirements: 1.1, 1.4, 1.5, 1.6, 2.5, 2.6, 2.8, 9.4, 9.5, 9.6, 10.6_

- [ ] 5.3 Implement client-only PDF unlock and encrypted upload
  - Create or update `components/DocumentUpload.tsx`, `lib/documents/fileValidation.ts`, and `lib/documents/pdfUnlock.ts` with the `PdfUnlocker` boundary; accept only Magic_Bytes-valid PDF/PNG/JPEG files and reject files above `1_468_006` bytes before encryption and immediately before transmission.
  - Keep the optional PDF password and unlocked PDF bytes in browser memory only, clear the password after success or failure, serialize sensitive fields and file bytes, encrypt them with the session DEK and AAD, and send only the encrypted payload, IV, MIME, envelope id, masked metadata, holder, dates, reminders, and review reasons to `POST /api/documents`.
  - _Design: Components and Interfaces > File validation and optional PDF unlocking; Components and Interfaces > Sensitive payload format; Error Handling > Encrypted PDF unlock failure._
  - _Requirements: 1.2, 1.3, 1.6, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 6.1, 6.3, 6.4, 6.7, 9.3, 9.8, 10.5_

- [ ] 5.4 Implement browser-only download, decrypt, and plaintext rendering
  - Create or update `components/DocumentDownload.tsx` and the client detail portion of `components/PersonalVault.tsx` to request encrypted bytes from `GET /api/documents/[id]/blob`, decrypt them in browser memory with the session DEK and AAD, and initiate a local download.
  - Clear decrypted bytes and structured fields after download, lock, unload, or decryption failure; render generic safe errors and never send plaintext file bytes, raw identifiers, or decrypted fields back to the server.
  - _Design: Client/server component boundary; Personal document service and routes; Error Handling > Download failure._
  - _Requirements: 1.2, 1.4, 1.5, 1.6, 3.7, 9.5, 9.7, 9.8, 10.1_

- [ ] 5.5 Add required UI and client-boundary tests
  - Create `test/unit/ui/personal-vault.test.tsx`, `test/unit/ui/vault-unlock.test.tsx`, and `test/unit/ui/document-upload.test.tsx` covering locked/unlocked rendering, country and holder selectors, optional PDF password cleanup, encrypted upload requests, passphrase modal behavior, rewrap-only changes, auto-lock UX, client-only download decryption, and no plaintext or secret-bearing header leakage.
  - Use request spies that inspect headers and serialized bodies without printing secret fixture values; assert receipt mode remains unchanged.
  - _Design: Testing Strategy > Browser/UI tests; Testing Strategy > Logging and fixture safety._
  - _Requirements: 1.2, 1.4, 1.5, 1.6, 2.6, 3.5, 3.6, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 11.9, 11.10_

- [ ] 5.6 Checkpoint - verify the Personal Vault UI and encrypted client flow
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Client/server component boundary; State transitions; Testing Strategy > Browser/UI tests._
  - _Requirements: 1.1, 1.2, 1.4, 1.5, 2.6, 3.5, 3.7, 9.1, 9.4, 9.5, 9.7, 9.8, 10.1_

## Wave 6: Vitest & fast-check Property Tests + Cloudflare D1 Verification

- [ ] 6.1 Finalize the feature test harness, tags, and redacted failure reporting
  - Update `vitest.config.ts`, `test/setup/fc.ts`, and create `test/helpers/secretAudit.ts` so focused properties run at least 100 times, `FC_RUNS=500 npx vitest --run --coverage` is the full-suite command, and every property uses `Feature: personal-document-vault, Property N: ...` tags.
  - Add shared generators and redacted diagnostics helpers under `test/helpers/personalDocumentArbitraries.ts` and `test/helpers/secretAudit.ts`; never include secret fixture values in seeds, assertion messages, logs, snapshots, or coverage diagnostics.
  - _Design: Correctness Properties; Testing Strategy > Pure unit and property tests; Testing Strategy > Logging and fixture safety._
  - _Requirements: 11.9, 11.10_

- [ ] 6.2 Write fast-check Property 1 for secret-free projections
  - Create `test/property/personal-document/secret-projections.property.test.ts` with tag `Feature: personal-document-vault, Property 1: Secret-free server projections`.
  - Generate secret-bearing records and assert route responses, ask answers, calendar descriptions, logs, and `/llms.txt` contain only allow-listed metadata and none of the passphrase, KEK, plaintext DEK, Raw_Identifier, decrypted payload, PDF password, or raw blob.
  - _Design: Correctness Properties > Property 1; Testing Strategy > Logging and fixture safety._
  - _Requirements: 1.2, 1.3, 8.7, 8.8, 10.2, 10.3, 10.4_

- [ ] 6.3 Write fast-check Property 2 for the 15-minute inactivity boundary
  - Create `test/property/personal-document/inactivity-lock.property.test.ts` with tag `Feature: personal-document-vault, Property 2: Inactivity lock boundary`.
  - Generate activity timestamps and assert the session remains unlocked before 15 minutes and locks at or after exactly 15 minutes without qualifying activity.
  - _Design: Correctness Properties > Property 2; State transitions._
  - _Requirements: 1.4, 9.4, 11.5_

- [ ] 6.4 Write fast-check Property 3 for explicit lock and unload cleanup
  - Create `test/property/personal-document/lock-cleanup.property.test.ts` with tag `Feature: personal-document-vault, Property 3: Lock and unload cleanup`.
  - Generate populated session values and assert explicit lock and unload remove passphrase, KEK, plaintext DEK, decrypted file bytes, and decrypted structured fields.
  - _Design: Correctness Properties > Property 3; State transitions; Client/server component boundary._
  - _Requirements: 1.5, 9.5, 11.9, 11.10_

- [ ] 6.5 Write fast-check Property 4 for envelope canary and wrong-passphrase behavior
  - Create `test/property/personal-document/envelope-canary.property.test.ts` with tag `Feature: personal-document-vault, Property 4: Envelope canary round trip`.
  - Generate valid passphrases and vault ids, assert exact `PAPERTRAIL_VAULT_OK` canary verification and DEK unwrap, and assert every different passphrase rejects with the same generic error shape.
  - _Design: Correctness Properties > Property 4; Components and Interfaces > Web Crypto envelope flow._
  - _Requirements: 2.1, 2.3, 2.4, 2.5, 11.4_

- [ ] 6.6 Write fast-check Property 5 for DEK re-wrap without document re-encryption
  - Create `test/property/personal-document/rewrap.property.test.ts` with tag `Feature: personal-document-vault, Property 5: Re-wrap preserves document ciphertext`.
  - Generate an envelope and encrypted document payload, change the passphrase, assert ciphertext and document IV bytes are unchanged, and verify the new passphrase unwraps the same DEK and decrypts the original payload.
  - _Design: Correctness Properties > Property 5; Components and Interfaces > Web Crypto envelope flow._
  - _Requirements: 2.6, 9.6, 11.4_

- [ ] 6.7 Write fast-check and boundary tests for Magic_Bytes and the exact upload cap
  - Create `test/property/personal-document/file-validation.property.test.ts` with tag `Feature: personal-document-vault, Property 6: Magic-byte and size validation`.
  - Generate valid PDF/PNG/JPEG signatures and unsupported bytes at lengths `1_468_006` and `1_468_007`; assert acceptance/rejection happens before encryption or persistence and encrypted-size accounting includes the 12-byte IV and 16-byte tag.
  - _Design: Correctness Properties > Property 6; Components and Interfaces > File validation and optional PDF unlocking._
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 11.5_

- [ ] 6.8 Write fast-check Property 7 for ICAO checksums
  - Create `test/property/personal-document/mrz-checksum.property.test.ts` with tag `Feature: personal-document-vault, Property 7: ICAO check-digit correctness`.
  - Generate valid TD1, TD2, and TD3 checked fields, assert document-number, birth-date, expiry-date, and composite checks pass, and mutate each checked digit to assert the affected check fails and the parser marks the field reviewable.
  - _Design: Correctness Properties > Property 7; MRZ layouts._
  - _Requirements: 4.1, 4.2, 4.3, 11.1_

- [ ] 6.9 Write fast-check Property 8 for TD1/TD2/TD3 parse round trips
  - Create `test/property/personal-document/mrz-layout.property.test.ts` with tag `Feature: personal-document-vault, Property 8: MRZ parse round trip`.
  - Generate valid records, format exact 3x30, 2x36, and 2x44 layouts, parse with an explicit reference date, and assert document code, number, issuing state, nationality, holder name, sex, optional data, format, and ISO dates round-trip.
  - _Design: Correctness Properties > Property 8; MRZ layouts; Components and Interfaces > MRZ parser._
  - _Requirements: 4.1, 4.6, 4.8, 11.1_

- [ ] 6.10 Write fast-check Property 9 for portrait normalization evidence
  - Create `test/property/personal-document/mrz-portrait.property.test.ts` with tag `Feature: personal-document-vault, Property 9: Portrait normalization preserves supported MRZ meaning`.
  - Generate supported vertical transformations with unique structural evidence and ambiguous/unsupported transformations; assert equivalent fields only for the former and null affected fields plus a review reason for the latter.
  - _Design: Correctness Properties > Property 9; MRZ parser > Portrait normalization._
  - _Requirements: 4.4, 4.5, 4.7, 11.2_

- [ ] 6.11 Write fast-check Property 10 for all registered country validators and masking
  - Create `test/property/personal-document/country-validators.property.test.ts` with tag `Feature: personal-document-vault, Property 10: Country validator soundness and masking`.
  - Iterate over all 22 registered country codes and every applicable registered document specification; generate valid normalized values and invalid shape/checksum values, then assert valid normalization/masking and invalid null-plus-review behavior.
  - _Design: Correctness Properties > Property 10; Components and Interfaces > Declarative country registry._
  - _Requirements: 5.5, 5.6, 5.10, 11.3_

- [ ] 6.12 Write fast-check Property 11 for registry uniqueness and immutability
  - Create `test/property/personal-document/registry-immutability.property.test.ts` with tag `Feature: personal-document-vault, Property 11: Registry immutability and uniqueness`.
  - Generate registry reads and duplicate registration attempts, assert duplicate rejection, unchanged read results, and an unchanged exact 22-code set.
  - _Design: Correctness Properties > Property 11; Components and Interfaces > Declarative country registry._
  - _Requirements: 5.2, 5.7, 5.8, 11.3_

- [ ] 6.13 Write fast-check Property 12 for a single holder-independent DEK
  - Create `test/property/personal-document/holder-key.property.test.ts` with tag `Feature: personal-document-vault, Property 12: Holder-independent single-key envelope`.
  - Generate documents for Self, Spouse, Child, Parent, and custom labels, assert every encrypted payload decrypts with the same vault DEK, and assert holder metadata creates no profile-specific key.
  - _Design: Correctness Properties > Property 12; Shared adapter contract; State transitions._
  - _Requirements: 6.5, 6.6, 11.4_

- [ ] 6.14 Write fast-check Property 13 for local/D1 adapter equivalence
  - Create `test/property/personal-document/adapter-equivalence.property.test.ts` with tag `Feature: personal-document-vault, Property 13: Adapter contract equivalence`.
  - Generate valid domain operation sequences and run them against equivalent local SQLite and D1-compatible fixtures; compare normalized metadata, encrypted bytes, holder filters, expiry queries, defaults, and review flags.
  - _Design: Correctness Properties > Property 13; Shared adapter contract; Testing Strategy > Migration parity tests._
  - _Requirements: 7.2, 7.3, 7.7, 11.6, 11.7_

- [ ] 6.15 Write fast-check Property 14 for calendar scopes and holder filters
  - Create `test/property/personal-document/calendar-scope.property.test.ts` with tag `Feature: personal-document-vault, Property 14: Calendar scope and holder filtering`.
  - Generate receipt events, document events, and holder filters; assert `receipts` preserves the existing set, `documents` returns only matching documents, and `all` returns the normalized union.
  - _Design: Correctness Properties > Property 14; Data Models > Calendar data model._
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 11.5_

- [ ] 6.16 Write fast-check Property 15 for multi-stage expiry alarms and safe ICS projection
  - Create `test/property/personal-document/calendar-alarms.property.test.ts` with tag `Feature: personal-document-vault, Property 15: Multi-stage expiry alarms`.
  - Generate valid expiry dates and unique reminder schedules, assert exactly one `VALARM` per configured offset with the matching negative trigger, and assert serialized events contain no raw identifier or decrypted field.
  - _Design: Correctness Properties > Property 15; Data Models > Calendar data model; Testing Strategy > Pure unit and property tests._
  - _Requirements: 8.5, 8.6, 8.7, 8.8, 11.5_

- [ ] 6.17 Write fast-check Property 16 for metadata-only Document_Ask answers
  - Create `test/property/personal-document/document-ask.property.test.ts` with tag `Feature: personal-document-vault, Property 16: Metadata-only document questions`.
  - Generate metadata sets and queries; assert unlocked answers contain only document type, holder, expiry, reminder, and masked identifier, while locked or unverified queries contain no document-specific details.
  - _Design: Correctness Properties > Property 16; Ask and machine-readable output._
  - _Requirements: 10.2, 10.3, 11.9, 11.10_

- [ ] 6.18 Write fast-check Property 17 for test diagnostic redaction
  - Create `test/property/personal-document/diagnostic-redaction.property.test.ts` with tag `Feature: personal-document-vault, Property 17: Test diagnostics redact secrets`.
  - Generate fixtures containing passphrases, raw identifiers, decrypted payloads, and raw blobs; capture logs, assertion messages, serialized diagnostics, and failure reports; assert none contain any generated secret.
  - _Design: Correctness Properties > Property 17; Testing Strategy > Logging and fixture safety._
  - _Requirements: 11.9, 11.10_

- [ ] 6.19 Run required local verification and offline-capable D1 migration/route checks
  - Create or update `test/integration/migration-parity.test.ts`, `test/integration/d1-routes.test.ts`, and `scripts/verify-d1.mjs` to apply local and D1 migrations, normalize tables/columns/defaults/checks/foreign keys/indexes, and compare schema semantics and route contracts.
  - The required test path must run with Node `v22.23.5`, no secrets, and no external network; if a real D1 binding is unavailable it must use the local D1-compatible fixture and clearly report deployment smoke as skipped rather than weakening or skipping local assertions.
  - Verify encrypted blob lifecycle, holder filtering, reminder defaults, exact size constraints, route rejection of secrets, receipt preservation, and D1/SQLite parity.
  - _Design: Testing Strategy > Node 22 integration tests; Testing Strategy > Cloudflare Workers/D1 integration tests; Testing Strategy > Migration parity tests; Error Handling > Migration mismatch._
  - _Requirements: 6.4, 6.7, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 10.1, 10.5, 11.6, 11.7, 11.8_

- [ ]* 6.20 Run the opt-in live Cloudflare deployment smoke test
  - Create or update `scripts/smoke-d1-deployment.mjs` to target `papertrail.prathamup123.workers.dev` only when explicit deployment credentials and an opt-in environment flag are present.
  - Smoke-test public envelope initialization, metadata-only listing, encrypted blob upload/retrieval, calendar scope filters, and redacted `/api/ask`; never send passphrases, plaintext DEKs, raw identifiers, decrypted payloads, PDF passwords, or raw blobs.
  - This is the only optional task because it requires external deployment credentials/network; all local tests and offline D1-compatible tests remain required.
  - _Design: Overview > live deployment target; Testing Strategy > Cloudflare Workers/D1 integration tests._
  - _Requirements: 7.1, 7.3, 7.6, 7.7, 10.1, 10.2, 10.5, 11.7_

- [ ] 6.21 Run final end-to-end verification and preserve receipt behavior
  - Create or update `test/integration/personal-document-end-to-end.test.ts` to initialize a vault, unlock it through the canary, validate and encrypt a document, persist and list metadata, filter by holder, export all/document calendar events, answer a metadata-only question, download/decrypt the blob in browser-memory test doubles, change the passphrase by re-wrap, lock, and assert cleanup.
  - Include receipt regression assertions for existing receipt routes, omitted `scope=receipts`, receipt calendar output, seed categories, and no changed receipt plaintext behavior.
  - Run `node --version` and require exactly `v22.23.5`, then run `npx tsc --noEmit`, `npx vitest --run`, and `FC_RUNS=500 npx vitest --run --coverage`; use `npm run build` only as an additional non-watch build check.
  - Record the known `better-sqlite3` ABI risk: local native SQLite work is valid only under Node `v22.23.5`, and changing Node versions requires reinstalling native dependencies before verification.
  - _Design: Testing Strategy > Node 22 integration tests; Testing Strategy > Browser/UI tests; Testing Strategy > Logging and fixture safety; Error Handling._
  - _Requirements: 1.1, 1.2, 1.4, 2.5, 2.6, 3.1, 3.7, 6.8, 7.2, 7.3, 8.1, 8.5, 9.1, 9.5, 9.6, 9.7, 10.2, 10.3, 11.6, 11.8, 11.9, 11.10_

- [ ] 6.22 Final checkpoint - confirm the complete feature under the pinned runtime
  - Confirm `node --version` prints exactly `v22.23.5`.
  - Run `npx tsc --noEmit` and `npx vitest --run`; never use `npm test` without `--run`.
  - _Design: Testing Strategy; Non-negotiable privacy boundary; Data Models > Migration parity._
  - _Requirements: 1.2, 2.6, 3.3, 6.4, 7.2, 7.3, 7.4, 8.8, 9.7, 10.5, 11.6, 11.7, 11.9, 11.10_

## Notes

- Tasks are ordered as Wave 0, then the six requested implementation waves. A later wave must not be used to complete an earlier wave's implementation task.
- No core implementation, unit/integration test, or fast-check property task is optional. The only optional marker is the external Cloudflare deployment smoke test in task 6.20.
- Every fast-check property task is required, uses at least 100 focused runs, and uses the exact feature/property tag format from the design. The full suite raises the run count with `FC_RUNS=500`.
- Existing receipt behavior, the three seeded receipt categories, and the `.kiro/hooks/verify-parser.json` hook remain in scope. The hook already runs a single pass through `npm test -- --run`; no task should invoke `npm test` without `--run`.
- Known native ABI risk: `better-sqlite3` must be installed and tested with Node `v22.23.5`. The runtime check is a prerequisite before any new `better-sqlite3` work and is repeated at every checkpoint and final verification.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["0.1"] },
    { "id": 1, "tasks": ["0.2"] },
    { "id": 2, "tasks": ["1.1"] },
    { "id": 3, "tasks": ["1.2"] },
    { "id": 4, "tasks": ["1.3"] },
    { "id": 5, "tasks": ["1.4"] },
    { "id": 6, "tasks": ["2.1", "2.2"] },
    { "id": 7, "tasks": ["2.3", "2.4"] },
    { "id": 8, "tasks": ["2.5"] },
    { "id": 9, "tasks": ["3.1", "3.2"] },
    { "id": 10, "tasks": ["3.3"] },
    { "id": 11, "tasks": ["3.4"] },
    { "id": 12, "tasks": ["3.5"] },
    { "id": 13, "tasks": ["3.6"] },
    { "id": 14, "tasks": ["4.1", "4.2"] },
    { "id": 15, "tasks": ["4.3"] },
    { "id": 16, "tasks": ["4.4"] },
    { "id": 17, "tasks": ["5.1"] },
    { "id": 18, "tasks": ["5.2", "5.3"] },
    { "id": 19, "tasks": ["5.4"] },
    { "id": 20, "tasks": ["5.5"] },
    { "id": 21, "tasks": ["5.6"] },
    { "id": 22, "tasks": ["6.1"] },
    { "id": 23, "tasks": ["6.2", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8", "6.9", "6.10", "6.11", "6.12", "6.13", "6.14", "6.15", "6.16", "6.17", "6.18"] },
    { "id": 24, "tasks": ["6.19"] },
    { "id": 25, "tasks": ["6.20", "6.21"] },
    { "id": 26, "tasks": ["6.22"] }
  ]
}
```
