# Implementation Plan: PaperTrail

## Overview

PaperTrail is built in seven sequential waves. Each wave uses only code from earlier waves. The language is TypeScript (strict) on Next.js 15 and React 19 (App Router), with `better-sqlite3`, `chokidar`, `zod`, `tesseract.js`, Tailwind CSS, and Lucide icons. Tests use Vitest and fast-check.

1. Scaffold and tooling
2. Money, validation, SQLite schema, persistence, and hash dedup primitives
3. Extraction pipeline and ingestion (watcher, upload and email endpoints)
4. Deadlines module and `.ics` generator
5. Price-hike detection and Ask My Drawer
6. UI (dashboard, drop zone, receipt detail, alerts, ask bar) and seed data
7. Final verification

> **Note: hook.** `.kiro/hooks/verify-parser.json` has been updated to the matcher `(^|/)(src/)?(lib|parser|utils|test)/.*\.(ts|tsx)$`. Saving a `.ts` or `.tsx` file under `lib/`, `parser/`, `utils/`, or `test/` (with an optional `src/` prefix) therefore runs `npm test -- --run`. The planned paths (`lib/...`, `test/property/src/lib/...`) match it either way, so the test file paths in this plan do not change. The `package.json` `test` script must be `vitest` so that `npm test -- --run` runs a single pass. The hook file is not edited by this plan.

> **Note: required tests.** Property tests P1 to P6 are required and are never marked optional. Only extra example-based unit tests carry the optional `*` marker. Integration tests are required.

> **Note: design gaps filled by this plan.** `persistReceipt()` lives in `lib/ingest/persistReceipt.ts`, and `lib/config.ts` holds environment settings. The design does not name either file. The `TermSpec` type is declared in `lib/extraction/types.ts` so that the parsers do not depend on `lib/deadlines`, which stays import-free.

## Tasks

- [x] 1. Wave 1: Project scaffold and tooling
  - [x] 1.1 Create the Next.js TypeScript project in the repository root
    - Create `package.json` with scripts `dev`, `build`, `start`, and `test` (`vitest`, so that `npm test -- --run` runs once). Add dependencies `next` (version 15), `react` and `react-dom` (version 19), `better-sqlite3`, `chokidar`, `zod`, `tesseract.js`, `pdfjs-dist` (PDF text-layer extraction, used in task 3.1), `lucide-react`, `tailwindcss`, `postcss`, `autoprefixer`, and dev dependencies `typescript`, `vitest`, `fast-check`, `@vitest/coverage-v8`, `@types/*` (including `@types/react` and `@types/react-dom` for React 19).
    - Create `tsconfig.json` with `strict: true` and the alias `@/*` for the repository root.
    - Create `next.config.mjs` with the stable top-level option `serverExternalPackages: ['better-sqlite3', 'chokidar']` and no `experimental` block. `instrumentation.ts` is stable in Next.js 15, so no config flag is needed. The root `instrumentation.ts`, which gates the watcher start on `process.env.NEXT_RUNTIME === 'nodejs'`, is created in task 3.10 once `startWatcher()` exists.
    - Update `.gitignore` for `data/`, `.next/`, `node_modules/`, `coverage/`, and `inbox-drop/.failed/`. Keep `inbox-drop/` itself tracked with a `.gitkeep`.
    - Design section: Architecture, Folder layout, Next.js 15 conventions.
    - _Requirements: 1.1, 1.3_

  - [x] 1.2 Configure Tailwind CSS and PostCSS
    - Create `tailwind.config.ts`, `postcss.config.mjs`, and `app/globals.css` with the Tailwind directives. The palette is added in Wave 6.
    - Create a minimal `app/layout.tsx` (React 19, App Router) that imports `globals.css`. It uses only `children`, so it has no `params` to await. Later tasks that add dynamic routes and pages must treat `params` and `searchParams` as Promises (see tasks 4.8, 6.5, and 6.6).
    - Do not add an `experimental` block to `next.config.mjs`. The root `instrumentation.ts` (task 3.10) needs no flag.
    - Design section: Server and client component split, Theme, Next.js 15 conventions.
    - _Requirements: 1.3_

  - [x] 1.3 Configure Vitest and the fast-check setup file
    - Create `vitest.config.ts`: node environment, `include: ['test/**/*.test.ts']`, `setupFiles: ['test/setup/fc.ts']`, the `@` alias, and V8 coverage with the design thresholds (`lib/deadlines`, `lib/ics`, `lib/extraction/money.ts`, `lib/recurring` at 95% lines and 90% branches, the rest of `lib/` at 85% lines, route handlers at 80% lines).
    - Create `test/setup/fc.ts`. It calls `fc.configureGlobal({ numRuns, seed })` with `numRuns = Math.max(100, Number(process.env.FC_RUNS ?? 100))` and `seed` from `FC_SEED` or a random integer. It logs `[fast-check] seed=<seed>` so a failure can be reproduced with `FC_SEED=<seed> FC_PATH=<path> vitest --run`.
    - Design section: Correctness Properties (fast-check configuration), Testing Strategy.
    - _Requirements: 2.1, 2.2, 2.3, 3.1, 3.2, 1.2_

  - [x] 1.4 Create the environment configuration module
    - Create `lib/config.ts` exporting `INBOX_DIR`, `DB_PATH` (`PAPERTRAIL_DB_PATH` override, default `./data/papertrail.db`), `MAX_INGEST_BYTES` (10 MB), `CONFIDENCE_THRESHOLD` (default 80), and `PRICE_HIKE_THRESHOLD_PCT` (integer 0 to 1000, default 0).
    - An invalid `PRICE_HIKE_THRESHOLD_PCT` throws a descriptive error and never falls back to a default.
    - Design section: Price-Hike Detection (Threshold math), Watcher and Ingestion, Deterministic Extraction Pipeline (c).
    - _Requirements: 1.1, 2.3_

  - [x] 1.5 Write the fast-check config sanity test and config example tests
    - Create `test/unit/fc-config.test.ts`. It asserts that the global fast-check `numRuns` is at least 100, including when `FC_RUNS=10` is set.
    - Create `test/unit/config.test.ts`. It covers the defaults and an invalid `PRICE_HIKE_THRESHOLD_PCT` (`-1`, `1001`, `1.5`, `abc`) throwing.
    - _Requirements: 2.3_

  - [x] 1.6 Checkpoint - end of Wave 1
    - Ensure all tests pass, ask the user if questions arise.

- [x] 2. Wave 2: Money, validation, SQLite schema and migrations, persistence, and dedup primitives
  - [x] 2.1 Implement shared extraction types and the money module
    - Create `lib/extraction/types.ts` with `ReviewReason`, `ExtractedLineItem`, `ExtractedReceipt`, `TermSpec`, and `ParsedReceipt`.
    - Create `lib/extraction/money.ts` with the static ISO 4217 exponent table, `parseMoney(raw, exponent)` (integer arithmetic only, with the separator rules from the design), `formatMoney(minor, currency, exponent)`, and currency resolution (`$ € £ ₹`, explicit ISO codes win, `¥` gives `currency_ambiguous`).
    - Design section: Money convention, Money parsing rules.
    - _Requirements: 2.1_

  - [x] 2.2 Write example unit tests for the money module
    - Create `test/unit/extraction/money.test.ts`. Cases: `parseMoney('5.123', 3) === null`, the European decimal comma, `1,299.00`, `(12.50)` and `12.50CR` as negatives, JPY grouping, an unsafe integer returning `null`, and `$` with `CAD` in the same document resolving to CAD.
    - _Requirements: 2.1_

  - [x] 2.3 Implement the zod schema, confidence score, and `validateExtraction()`
    - Create `lib/extraction/schema.ts` with `ExtractedReceiptSchema` (strict, safe integers, real calendar dates).
    - Create `lib/extraction/confidence.ts` with the deterministic 0 to 100 score table.
    - Implement `validateExtraction()`: a structural failure returns `failed` with the zod issues. A semantic failure sets `needs_review` and appends `ReviewReason`s without changing any value. Add `tax_or_tip_unreadable` when the balance fails and tax or tip is `null`.
    - Null total rule: a `null` `total_minor` is valid for the schema. `validateExtraction()` sets `needs_review`, appends the reason `total_unreadable`, and skips the balance rules (`balance_mismatch` and `tax_or_tip_unreadable` are not evaluated). `computeConfidence()` returns 0 whenever `total_minor` is `null`, regardless of the other components, so the result is below `CONFIDENCE_THRESHOLD` and triggers the fallback tiers (task 3.6).
    - Design section: Deterministic Extraction Pipeline (c) Confidence score (Null total rule), (d) Structured validation, Balance invariant (Null total).
    - _Requirements: 2.1_

  - [x] 2.4 Implement the SQLite connection, migration runner, and migration `0001_init.sql`
    - Create `lib/db/migrations/0001_init.sql` with the `receipts`, `line_items`, and `alerts` tables, the indexes, and the `v_receipt_balance` view, exactly as in the design DDL. Include every table CHECK, among them `needs_review = 1 OR balance_delta_minor BETWEEN -1 AND 1` and the null-total CHECK `total_minor IS NOT NULL OR (needs_review = 1 AND balance_delta_minor = 0 AND confidence = 0)`. The view excludes rows with a null total (`WHERE r.total_minor IS NOT NULL`).
    - Create `lib/db/migrate.ts`. It reads `PRAGMA user_version`, applies each pending file in one transaction, and sets `user_version`.
    - Create `lib/db/connection.ts`. It keeps a singleton on `globalThis`, sets the pragmas (`journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 5000`), and runs migrations once. It exports a factory that accepts `:memory:` and never seeds, so test databases start empty. The singleton getter `getDb()` is the only place that will seed (task 6.7).
    - Design section: Data Models (Library, pragmas, migrations; DDL; Balance invariant).
    - _Requirements: 1.2, 2.1_

  - [x] 2.5 Add the in-memory database test helper and migration integration tests
    - Create `test/helpers/db.ts` exporting `freshDb()`: a `:memory:` database from the connection factory with migrations applied and no seed, so every test starts empty. Tests pass this handle as `db` and never use the singleton.
    - Create `test/integration/migrations.test.ts`. It asserts that the CHECK constraints reject a float `amount_minor`, `purchase_date = '2023-02-30'`, an unflagged row with `balance_delta_minor = 2`, and a row with a null `total_minor` and `needs_review = 0`, `confidence > 0`, or `balance_delta_minor <> 0` (all rejected by the null-total CHECK, while `needs_review = 1`, delta 0, and `confidence = 0` is accepted). It also asserts that `ON DELETE CASCADE` removes line items and alerts, and that `UNIQUE (receipt_id, type)` blocks duplicate alerts.
    - _Requirements: 1.2, 2.1_

  - [x] 2.6 Implement hashing, hash lookup, and `persistReceipt()`
    - Create `lib/ingest/hash.ts` (`sha256` of the exact bytes).
    - Create `lib/db/queries.ts` with `findReceiptIdByHash(db, sha)`.
    - Create `lib/ingest/persistReceipt.ts` with the signature `persistReceipt(db, validated, ctx)`. It uses only the handle it is given. Inside `db.transaction()` it runs `INSERT ... ON CONFLICT(file_sha256) DO NOTHING RETURNING id` and returns `duplicate` with a rollback when no row comes back. It inserts line items with `position`, computes and writes `balance_delta_minor` (the placeholder 0 when `total_minor` is `null`, with `needs_review = 1`, the reason `total_unreadable`, and `confidence = 0`, and no `balance_mismatch` or `tax_or_tip_unreadable` evaluation), and inserts a `needs_review` alert (severity `warning` once migration `0002` exists). The deadline (Wave 4) and recurring-detection (Wave 5) work is added later as the design's step 5.
    - Design section: Deduplication flow, Persist in a single transaction (steps 1 to 4 and 6), Balance invariant (Null total).
    - _Requirements: 1.2, 2.1_

  - [x] 2.7 Write property test P1: Currency integer math and balance invariant
    - File: `test/property/src/lib/extraction/money-balance.p1.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 1: Currency integer math and balance invariant`.
    - **Property 1: Currency integer math and balance invariant.** For any list of line items, tax, and tip that are safe non-negative integers, with `total_minor` computed by integer addition, `sum(items) + tax + tip === total_minor` and every value is a safe integer. A receipt persisted with `persistReceipt(db, ...)` into a `freshDb()` database (no seeding) and read through `v_receipt_balance` has `stored_delta_minor === computed_delta_minor === 0`. For any total perturbation `e` in `[-5, 5]`, the receipt is stored unflagged if and only if `|e| <= 1`. Otherwise it has `needs_review = 1`, the reason `balance_mismatch`, and a stored delta of exactly `e`, with nothing rounded. For any receipt whose total is `null`, the stored row has `balance_delta_minor = 0`, `needs_review = 1`, the reason `total_unreadable`, and `confidence = 0`, and it is excluded from `v_receipt_balance`. For `c` in `{USD (2), JPY (0), KWD (3)}` and any safe integer `n`, `parseMoney(formatMoney(n, c, exp), exp) === n`. For exponent 3, the round trip is checked only for `|n| >= 1_000_000`.
    - **Validates: Requirements 2.1**

  - [x] 2.8 Write example unit tests for validation and persistence
    - Create `test/unit/extraction/validate.test.ts`. It checks that zod rejects a float amount, an impossible date, a non-ISO currency, and an unknown key, and that a semantic failure keeps values unchanged. It also asserts that a `null` `total_minor` passes the schema, gets `total_unreadable`, and skips the balance reasons, and that `computeConfidence()` returns 0 for a null total whatever the other fields are.
    - Create `test/integration/persist.test.ts`. It runs on `freshDb()`, passes that handle to `persistReceipt(db, ...)`, and does no seeding. It covers a balanced insert, an unbalanced insert flagged `needs_review` with a `needs_review` alert, a duplicate hash returning `duplicate` with zero new `line_items` or `alerts`, a null-total insert stored with `balance_delta_minor = 0`, `needs_review = 1`, the reason `total_unreadable`, `confidence = 0`, and a `needs_review` alert, and rollback on a mid-transaction error leaving no partial rows.
    - _Requirements: 1.2, 2.1_

  - [x]* 2.9 Write additional example tests for currency resolution
    - Extend `test/unit/extraction/money.test.ts` with `¥` giving `currency_ambiguous` and `currency = null`, `₹` giving INR, and an unparseable labelled amount giving `amount_unparseable`.
    - _Requirements: 2.1_

  - [x] 2.10 Checkpoint - end of Wave 2
    - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Wave 3: Extraction pipeline and ingestion (watcher, upload and email endpoints)
  - [x] 3.1 Implement type detection and text normalization
    - Create `lib/extraction/detectType.ts`. It checks magic bytes in the order `%PDF-`, PNG, JPEG, then valid UTF-8 without NUL (`html` when `<html` or `<body` appears in the first 2 KB, otherwise `text`). Anything else is `unsupported_type`.
    - Create `lib/extraction/normalizeText.ts` with the fixed HTML tag-stripping routine that keeps line breaks for `<br>`, `<tr>`, `<p>`, and `<li>`. Add extraction of an embedded PDF text layer.
    - Design section: Deterministic Extraction Pipeline (a), (b) Inputs.
    - _Requirements: 1.1, 1.3_

  - [x] 3.2 Create the receipt fixtures
    - Create `test/fixtures/receipts/` with the 4 seed documents: an electronics purchase with a printed warranty, a restaurant split bill, the earlier streaming invoice, and the latest streaming invoice dated 27 to 33 days later with a higher total.
    - Add edge documents: unreadable total (a `null` total), imbalance of 2, JPY, KWD, European decimal comma, leap-day purchase, Dec 31 purchase, "standard return policy" wording, and no merchant.
    - _Requirements: 2.1, 2.2, 2.3_

  - [x] 3.3 Implement the parser framework and the `genericPos` template
    - Create `lib/extraction/parsers/index.ts` with the ordered template registry and deterministic tie-break to the earlier template.
    - Create `lib/extraction/parsers/provenance.ts`. A value without a source substring is discarded.
    - Create `lib/extraction/parsers/genericPos.ts` with anchored regexes for merchant, date, line items, subtotal, tax, tip, total, and return and warranty phrases (`printed`, `standard`, `unprinted`, `none`). A field that is not found stays `null`.
    - Design section: Deterministic Extraction Pipeline (b).
    - _Requirements: 2.1, 2.2_

  - [x] 3.4 Implement the `restaurantSplit` and `subscriptionInvoice` templates
    - Create `lib/extraction/parsers/restaurantSplit.ts` and `lib/extraction/parsers/subscriptionInvoice.ts` (sets `is_recurring` candidate wording and returns term source `none` for returns and warranty).
    - Register both templates in `lib/extraction/parsers/index.ts`.
    - _Requirements: 2.1, 2.3_

  - [x] 3.5 Write example unit tests for the parsers against the fixtures
    - Create `test/unit/extraction/parsers.test.ts`. It runs each fixture through the parser and asserts merchant, date, integer line items, total, currency, and term sources.
    - It also asserts that determinism holds (same bytes give the same output), an unreadable total is `null` (the parser output has no total, and after validation the receipt has `needs_review`, the reason `total_unreadable`, and `confidence = 0`), and an imbalance of 2 gives `balance_mismatch`.
    - _Requirements: 2.1, 2.2_

  - [x] 3.6 Implement the OCR and vision fallback tiers and the extraction orchestrator
    - Create `lib/extraction/ocr.ts`, a `tesseract.js` wrapper with an injectable engine.
    - Create `lib/extraction/vision.ts`, an optional provider interface that is skipped when no provider is configured through the environment.
    - Create `lib/extraction/extract.ts`. It runs the next tier when `confidence < CONFIDENCE_THRESHOLD` or the balance fails, and only for image and PDF input. A `null` total forces `confidence = 0`, so it always triggers the next available tier. Text, HTML, and email sources never use fallback and are stored with `needs_review = 1`. It keeps the higher-confidence result and prefers the earlier tier on a tie. A vision result is stored with `needs_review = 1` unless its delta is exactly 0. A vision result with a `null` total has no cross-check, so it stays flagged `total_unreadable`.
    - Design section: Deterministic Extraction Pipeline (c).
    - _Requirements: 1.1, 2.1_

  - [x] 3.7 Implement quarantine and vault file storage
    - Create `lib/ingest/quarantine.ts`. It moves or writes a failed file to `inbox-drop/.failed/<sha8>-<filename>` with a `<name>.error.json` sidecar containing `{ reason, stage, at }`.
    - Create `lib/ingest/vault.ts`. It copies bytes to `data/vault/<sha256>.<ext>` and removes the copy on rollback.
    - Design section: Error Handling.
    - _Requirements: 1.1, 1.2_

  - [x] 3.8 Implement `ingestFile()`
    - Create `lib/ingest/ingestFile.ts` with the `IngestInput`, `IngestStatus`, and `IngestResult` types from the design. `IngestInput` includes the optional `db?: Database` (a `better-sqlite3` handle). It defaults to the singleton `getDb()` from `lib/db/connection.ts`. When `db` is passed, `ingestFile()` and `persistReceipt(db, ...)` (and later the recurring detection) use that handle and never touch the singleton.
    - Flow: reject bytes over `MAX_INGEST_BYTES`, hash, fast-path duplicate lookup, detect type, extract, validate, copy to the vault, and persist in one transaction. It never throws for bad input. A structural failure is quarantined and returns `failed`. A race-lost insert returns `duplicate` with the existing id. Transient errors are retried twice with 500 ms and 1500 ms backoff.
    - Design section: Shared ingestion function (Database injection), Ingestion flow, Deduplication flow.
    - _Requirements: 1.1, 1.2, 1.3_

  - [x] 3.9 Write property test P3: SHA-256 dedup idempotency
    - File: `test/property/src/lib/ingest/dedup.p3.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 3: SHA-256 dedup idempotency`.
    - **Property 3: SHA-256 dedup idempotency.** For any text receipt document `D` (built by `receiptDocArb` from generated merchant, date, items, and total) and any `N` from 2 to 6, ingesting the bytes of `D` `N` times with `ingestFile({ bytes, filename, source: 'upload', db })`, sequentially or concurrently, against one `freshDb()` handle (no seeding, no singleton), leaves exactly one `receipts` row with `file_sha256 = sha256(D)`. The first result is `created` or `needs_review`, and every other result is `duplicate` with the same `receiptId`. The `line_items` and `alerts` counts do not change after the first ingest. Bytes that differ in any one position produce a separate receipt.
    - **Validates: Requirements 1.2**

  - [x] 3.10 Implement the watcher service and instrumentation hook
    - Create `lib/watcher/startWatcher.ts` with the chokidar options from the design (`ignoreInitial: false`, `depth: 0`, `awaitWriteFinish` 500 ms and 100 ms, ignore dotfiles and `~ .tmp .part .crdownload .swp` files).
    - Add the extension filter in the `add` handler (`.pdf`, `.png`, `.jpg`, `.jpeg`, case-insensitive), a concurrency-1 queue, the `globalThis.__papertrailWatcher` singleton guard, and `SIGINT` and `SIGTERM` shutdown. The watch directory and an optional `db` are injectable for tests. The `db` is forwarded to `ingestFile({ ..., db })`, and when it is unset the watcher uses `getDb()`.
    - Create `instrumentation.ts` at the repository root. This is the stable Next.js 15 hook, so no config flag is needed. `register()` is `async` and dynamically imports `./lib/watcher/startWatcher` and calls `startWatcher()` only when `process.env.NEXT_RUNTIME === 'nodejs'`.
    - Design section: Watcher service, Next.js 15 conventions.
    - _Requirements: 1.1, 1.2_

  - [x] 3.11 Implement `POST /api/ingest/upload`
    - Create `app/api/ingest/upload/route.ts` with `runtime = 'nodejs'`. It reads `multipart/form-data` `files` parts, detects the type from magic bytes, calls `ingestFile()` per file in request order, and returns `{ results }`.
    - Status mapping: 201 when at least one file is `created` or `needs_review`, 200 when all are `duplicate`, 422 when all are `rejected` or `failed`, 400 for a non-multipart request or no `files` part, 413 for an oversized body, and 500 `{ "error": "internal_error" }` for an unexpected exception.
    - Design section: API: POST /api/ingest/upload.
    - _Requirements: 1.3, 1.2_

  - [x] 3.12 Implement `POST /api/ingest/email`
    - Create `app/api/ingest/email/route.ts` with `runtime = 'nodejs'` and a strict zod request schema (`from`, `subject`, `body`, `bodyFormat`, `receivedAt`, `attachments`).
    - Each PDF, PNG, or JPEG attachment becomes its own `ingestFile()` call with `source: 'email'`, and invalid base64 gives a `rejected` result for that attachment only. A non-empty body is ingested as its own document (`email-<sha8>.txt` or `.html`). A body with no receipt data and attachments present is `rejected` with `no_receipt_in_body`. `from` and `subject` are stored in `source_meta` only.
    - Invalid JSON or schema violations return 400 `{ "error": "invalid_request", "issues": [...] }`. Status mapping otherwise matches the upload route.
    - Design section: API: POST /api/ingest/email.
    - _Requirements: 1.3, 1.2_

  - [x] 3.13 Write the watcher integration test (temp directory)
    - Create `test/integration/watcher.test.ts` using `fs.mkdtemp` and an injected `freshDb()` handle passed to `startWatcher()` (no seeding).
    - Assert that a dropped fixture appears as a receipt within 2000 ms (AC 1.1), that `.failed/`, `.tmp`, and dotfiles are ignored, that an unsupported extension is left untouched, that a second `startWatcher()` call returns the same instance, and that restarting the watcher on the same folder creates no duplicate rows.
    - _Requirements: 1.1, 1.2_

  - [x] 3.14 Write the upload and email route integration tests
    - Create `test/integration/ingest-routes.test.ts`. It calls the route handlers directly with `Request` objects. The route handlers use `getDb()`, so this test file sets `PAPERTRAIL_DB_PATH` to a file under `fs.mkdtemp` before the first `getDb()` call. It uses edge fixtures and asserts on returned receipt ids, not on table-wide row counts, so it holds once the singleton seeds the 4 seed rows (task 6.7).
    - Cover 201, 200 (all duplicate), 422, 400, and 413 for upload, and 400 for a bad email body, an invalid base64 attachment, the second-click-same-payload duplicate case, and a changed order number creating a new receipt (AC 1.3).
    - _Requirements: 1.3, 1.2_

  - [x] 3.15 Write example unit tests for `ingestFile()`
    - Create `test/unit/ingest/ingestFile.test.ts`. Pass a `freshDb()` handle as `db` in every call. Cover `rejected` for an unsupported type and for bytes over 10 MB, `failed` with a quarantined file and `.error.json` sidecar for a structural failure, the OCR fallback using a stub engine, and the vault file removed on rollback.
    - _Requirements: 1.1, 1.2_

  - [x]* 3.16 Write additional parser and OCR example tests
    - Add an opt-in slow test (`RUN_OCR=1`) that runs real `tesseract.js` on a PNG fixture.
    - Add extra parser cases for HTML and email bodies and for a PDF with a text layer.
    - _Requirements: 1.1, 2.1_

  - [x] 3.17 Checkpoint - end of Wave 3
    - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Wave 4: Deadlines module and `.ics` generator
  - [x] 4.1 Implement the pure deadlines module
    - Create `lib/deadlines/index.ts` with no imports, no clock, and no `Date`. Implement `isLeapYear`, `daysInMonth`, `parseDateOnly`, `toDayNumber`, `fromDayNumber`, `addDays`, `addMonths`, `addYears`, `addTerm`, `daysBetween`, `computeDeadlines`, `reminderDate`, and the defaults (30 return days, 365 warranty days).
    - Rules: clamp the day to the target month, compute each deadline once from `purchase_date` (no chaining), the return deadline is inclusive, `is_estimated` is true for `standard` and `unprinted` sources, `none` gives `null`, a `null` purchase date gives no deadlines, and out-of-range input throws `RangeError`.
    - Design section: Deadline Calculation Module.
    - _Requirements: 2.2_

  - [x] 4.2 Write property test P2: Leap-year and month-end deadline accuracy
    - File: `test/property/src/lib/deadlines/calendar-math.p2.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 2: Leap-year and month-end deadline accuracy`.
    - **Property 2: Leap-year and month-end deadline accuracy.** For any valid `DateOnly` `p` between 1900 and 2200 and any `n` in a bounded range, `addDays`, `addMonths`, and `addYears` equal an independent days-in-month-table oracle (test code only) and always return a valid calendar date. `n <= m` implies `addDays(p, n) <= addDays(p, m)`, and the same holds for months. `daysBetween(p, addDays(p, n)) === n`, `addDays(p, daysBetween(p, addTerm(p, t))) === addTerm(p, t)`, and `fromDayNumber(toDayNumber(p)) === p`. The fixed examples from the design (`2024-01-31 + 1 month = 2024-02-29`, `2024-02-29 + 12 months = 2025-02-28`, `isLeapYear(1900/2000/2100)`, `2023-12-31 + 1 day = 2024-01-01`) are asserted in the same file.
    - **Validates: Requirements 2.2**

  - [x] 4.3 Write example unit tests for the deadlines module
    - Create `test/unit/deadlines/deadlines.test.ts`. Cover `computeDeadlines` for `printed`, `standard`, `unprinted`, and `none` sources, a `null` purchase date, `is_estimated` flags, `Deadline.days` round-tripping through `addDays`, the 30-day inclusive return example (`2024-01-02` gives `2024-02-01`), and `RangeError` for an invalid date.
    - _Requirements: 2.2_

  - [x] 4.4 Wire deadlines into extraction and persistence
    - Update the parsers to reject printed terms above 36500 days, 1200 months, or 100 years (deadline stays `null`, provenance records `term_out_of_range`).
    - Fill `ExtractedReceipt.return_window` and `warranty` from `computeDeadlines()` (`days = daysBetween(purchase, date)`). Use `unprinted` only for retail purchase templates.
    - Update `lib/ingest/persistReceipt.ts` (step 5) to write `return_window_days`, `return_deadline`, `return_window_is_estimated`, `warranty_days`, `warranty_expires_on`, and `warranty_is_estimated`, and to insert `return_window` and `warranty_expiry` alerts with `due_on` for each non-null deadline.
    - Design section: Deadline Calculation Module (rules 8 to 12).
    - _Requirements: 2.2, 3.1_

  - [x] 4.5 Implement the `.ics` generator
    - Create `lib/ics/escape.ts` (`escapeText`, `unescapeText`), `lib/ics/fold.ts` (`foldLine`, `unfold`, 75-octet limit, code-point-safe), and `lib/ics/build.ts` (`buildCalendar`).
    - Rules: CRLF on every line, UID `receipt-<id>-<kind>@papertrail.local`, all-day `DTSTART` and exclusive `DTEND = addDays(deadline, 1)` from `lib/deadlines`, `DTSTAMP` passed in, `VALARM` with `TRIGGER:-P<N>D` (default 3), `TRANSP:TRANSPARENT`, the "Estimated" description for estimated deadlines, and `RangeError` on an empty list.
    - Design section: .ics Generator.
    - _Requirements: 3.1_

  - [x] 4.6 Write property test P4: `.ics` validity
    - File: `test/property/src/lib/ics/validity.p4.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 4: .ics validity`.
    - **Property 4: `.ics` validity.** For any events built from generated text (including `;`, `,`, `\`, newlines, `é`, `日`, and emoji), dates, and ids, the output of `buildCalendar` has every physical line at most 75 octets and decodable as strict UTF-8, uses CRLF only, ends with a final CRLF, satisfies `unfold(foldLine(x)) === x` and `unescapeText(escapeText(s)) === s`, has `DTEND = DTSTART + 1 day` including at Dec 31 and Feb 28/29, and gives the same `UID` for the same receipt id and kind and a different `UID` for a different pair.
    - **Validates: Requirements 3.1**

  - [x] 4.7 Write example unit tests for the `.ics` generator
    - Create `test/unit/ics/ics.test.ts`. Cover the exact header lines, the `VALARM` text and `TRIGGER:-P3D`, omission of `VALARM` when `alarmLeadDays` is `null`, the estimated description text, byte-identical output for the same input, and `RangeError` on an empty list.
    - _Requirements: 3.1_

  - [x] 4.8 Implement the calendar routes
    - Create `app/api/receipts/[id]/calendar.ics/route.ts` and `app/api/calendar.ics/route.ts` with `runtime = 'nodejs'`. Add the supporting read queries to `lib/db/queries.ts`.
    - Query parameters: `kind` (`return`, `warranty`, or `all`), `alarm` (0 to 60 or `none`, default 3), and `from` (bulk only, default today UTC). The bulk route returns at most 1000 events.
    - Headers: `Content-Type: text/calendar; charset=utf-8`, `Content-Disposition` with an integer-built filename, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
    - Errors: 400 `invalid_request` (id not matching `^[1-9][0-9]{0,15}$`, unknown `kind`, bad `alarm` or `from`), 404 `not_found`, and 404 `no_deadline`.
    - Design section: Routes (.ics Generator).
    - _Requirements: 3.1_

  - [x] 4.9 Write the calendar route integration tests
    - Create `test/integration/calendar-routes.test.ts` on an in-memory database. Cover a valid single-receipt download, the bulk download, headers, the three 400 cases, both 404 cases, and the `alarm=none` variant.
    - _Requirements: 3.1_

  - [x] 4.10 Write the persisted-deadline integration test
    - Create `test/integration/deadlines-persist.test.ts`. Ingest the electronics fixture and a "standard return policy" fixture. Assert the stored `return_deadline`, `warranty_expires_on`, `*_is_estimated` flags, the `return_window` and `warranty_expiry` alerts with `due_on`, no deadlines for the restaurant and subscription fixtures, and no deadlines when the purchase date is `null`.
    - _Requirements: 2.2, 3.1_

  - [x] 4.11 Checkpoint - end of Wave 4
    - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Wave 5: Price-hike detection and Ask My Drawer
  - [x] 5.1 Add migration `0002_recurring.sql` and the normalization module
    - Create `lib/db/migrations/0002_recurring.sql` with `series_key`, `alerts.severity`, and `idx_receipts_series`, exactly as in the design.
    - Create `lib/recurring/normalize.ts` with `merchantKey` (NFKC, lowercase, diacritics stripped, punctuation collapsed, legal suffixes dropped), `itemKey` (largest line item, digit and month tokens removed), and `seriesKey` (`null` when the merchant is `null`).
    - Design section: Price-Hike Detection (Migration, Normalization).
    - _Requirements: 2.3_

  - [x] 5.2 Implement the integer threshold module
    - Create `lib/recurring/threshold.ts` with `isPriceHike(old, new, pct)` (BigInt product, throws `RangeError` on non-integers) and `percentTenths(old, new)` (display only).
    - Design section: Threshold math.
    - _Requirements: 2.3_

  - [x] 5.3 Implement recurring detection and wire it into `persistReceipt()`
    - Create `lib/recurring/detect.ts`. Find the most recent prior receipt of the same `series_key` and currency (`needs_review = 0`, `total_minor > 0`, strictly earlier date). Check the cadence bands (6-8, 27-33, 88-94, 360-371 days) with `daysBetween`.
    - Update `lib/ingest/persistReceipt.ts` to set `merchant_key`, `series_key`, `is_recurring`, `price_hike_detected`, and `price_hike_delta_minor` (exactly `new - old`), to upsert the `price_hike` alert with the severity table (critical at 20% or more, otherwise warning) and a message built from stored integers, to set `severity = 'warning'` on the `needs_review` alert, and to re-evaluate or clear the nearest later occurrence for out-of-order ingest.
    - Design section: Recurrence and baseline, Writing the alert, Severity.
    - _Requirements: 2.3_

  - [x] 5.4 Write property test P5: Price-hike threshold monotonicity and integer exactness
    - File: `test/property/src/lib/recurring/price-hike.p5.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 5: Price-hike threshold monotonicity and integer exactness`.
    - **Property 5: Price-hike threshold monotonicity and integer exactness.** For safe integers `old > 0`, `new >= 0`, and `pct` in `[0, 1000]`, `isPriceHike` equals the BigInt oracle `new > old && (new - old) * 100n >= old * pct`. It is false whenever `new <= old`. It is monotone in `new`, anti-monotone in `pct`, and unchanged when both prices are multiplied by `k >= 1`. For any series of 2 to 6 invoices with the same merchant, item, and currency, dated one cadence band apart, whose last total is higher than the one before it, persisting the series stores exactly one `price_hike` alert on the last invoice with `delta_minor = last - previous`, and re-running detection leaves one alert. A single receipt gives no alert. For any two receipts of the same series, the later one is flagged only when the gap is inside a cadence band and the price rose.
    - **Validates: Requirements 2.3**

  - [x] 5.5 Write the price-hike integration tests
    - Create `test/integration/price-hike.test.ts` on an in-memory database with migrations `0001` and `0002`.
    - Cover no prior (no flag), gaps of 5, 6, 8, 9, 26, 27, 33, and 34 days, a hike on the first pair of a series, an unchanged price after a hike (no new alert), a currency change starting a new series, inserting an earlier invoice after a later one making the later one qualify, and clearing a flag that no longer qualifies.
    - _Requirements: 2.3_

  - [x]* 5.6 Write extra example tests for normalization and thresholds
    - Create `test/unit/recurring/normalize.test.ts` and `test/unit/recurring/threshold.test.ts`. Cover `"Netflix, Inc."` and `"NETFLIX INC"` both giving `netflix`, `"Premium - Jan 2024"` and `"Premium - Feb 2024"` both giving `premium`, `percentTenths` flooring (`161` for 16.1%), and `isPriceHike` throwing `RangeError` for a float.
    - _Requirements: 2.3_

  - [x] 5.7 Implement question parsing
    - Create `lib/ask/parseQuestion.ts` with `parseQuestion(question, today)`. It returns the intent (`warranty_expiry`, `return_deadline`, `total_spent`, `price_hike`, `find`), the date range (this and last month and year, a named month and year, or two ISO dates, resolved with `lib/deadlines`), the amount bounds parsed at exponents 0, 2, and 3, and at most 5 keywords with plural stems.
    - Design section: Ask My Drawer (Grounded flow, step 1).
    - _Requirements: 3.2_

  - [x] 5.8 Implement retrieval
    - Create `lib/ask/retrieve.ts` with prepared statements only. User text reaches SQLite only as bound parameters, `LIKE` values escape `%`, `_`, and `\`, keywords AND across `merchant_key` and line item descriptions, results are ordered by `purchase_date DESC, id DESC` with `LIMIT 20`, and sums count only `needs_review = 0` rows with a non-null total, grouped by currency.
    - Design section: Ask My Drawer (Grounded flow, step 2).
    - _Requirements: 3.2_

  - [x] 5.9 Implement answer composition and verification
    - Create `lib/ask/answer.ts` with `answerQuestion(db, question, today, { phraser? })`. It builds `Citation`s from stored rows (`formatMoney` for `amount_display`), composes the deterministic template answer (estimated and needs-review wording included), and returns `not_found` with the fixed text and no citations when nothing matches. An optional injectable LLM phraser is used only when `ASK_LLM_PROVIDER` is set, with a 3 s timeout.
    - Create `lib/ask/verify.ts` with `verifyAnswer(answer, citations)`: money tokens, `#<id>` references, other numeric tokens, and aggregate sums. A failing LLM answer falls back to the template with `phrasing: 'template'`. A failing template answer throws, which the route maps to 500 `ungrounded_answer`.
    - Design section: Ask My Drawer (Grounded flow, steps 3 to 7).
    - _Requirements: 3.2_

  - [x] 5.10 Implement `POST /api/ask`
    - Create `app/api/ask/route.ts` with `runtime = 'nodejs'` and a strict zod schema (`question` trimmed, 1 to 500 characters). Return 200 for `answered` and `not_found`, 400 `invalid_request` for a bad body, 500 `internal_error` for an unexpected error, and 500 `ungrounded_answer` when verification of a template answer fails.
    - Design section: Ask My Drawer (Contract).
    - _Requirements: 3.2_

  - [x] 5.11 Write property test P6: Ask My Drawer grounding
    - File: `test/property/src/lib/ask/grounding.p6.property.test.ts`. The path matches the hook regex.
    - Tag: `// Feature: papertrail, Property 6: Ask My Drawer grounding`.
    - **Property 6: Ask My Drawer grounding.** For any generated vault contents (seeded into in-memory SQLite) and any question string, including random text and SQL-like strings, every citation `receipt_id` exists in `receipts` and its `amount_minor`, `currency`, and `date` equal the stored values. An aggregate `amount_minor` equals the sum of its cited receipts for that currency. Every money token in `answer` equals some citation's `amount_display`, and every `#<id>` in `answer` is a cited id. `citations.length === 0` if and only if `status === 'not_found'`, and a not-found answer contains no digits. A lying LLM phraser stub that adds an invented amount or receipt id is rejected and the response has `phrasing: 'template'`. The `receipts` row count is unchanged after the call.
    - **Validates: Requirements 3.2**

  - [x] 5.12 Write the Ask My Drawer example and route tests
    - Create `test/unit/ask/parseQuestion.test.ts` with the intent, date range, amount bound, keyword, and plural-stem cases, using a fixed `today`.
    - Create `test/integration/ask.test.ts` on an in-memory database. Cover a warranty question (`"When does my headphones warranty expire?"`) citing the stored receipt id and amount, `"Total spent this month"` with per-currency aggregate citations, a not-found answer, an estimated-deadline sentence, a `needs_review` receipt statement, a SQL-injection string leaving the table intact, and the route statuses 200, 400, and 500.
    - _Requirements: 3.2_

  - [x] 5.13 Checkpoint - end of Wave 5
    - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Wave 6: UI (dashboard, drop zone, receipt detail, alerts, ask bar) and seed data
  - [x] 6.1 Add dashboard queries and the vault version route
    - Extend `lib/db/queries.ts` with `listReceipts`, `getReceiptWithItems`, `listOpenAlerts`, and `getVaultVersion` (a string derived from stored row counts and maximum ids of `receipts` and `alerts`).
    - Create `app/api/vault/version/route.ts` with `runtime = 'nodejs'` and `Cache-Control: no-store`.
    - Design section: Server and client component split (LiveRefresh).
    - _Requirements: 1.1, 2.3_

  - [x] 6.2 Implement the dark theme, layout shell, and `CountdownBadge`
    - Add the "Paper Graveyard to Living Vault" palette (including emerald and amber) to `tailwind.config.ts`, and update `app/globals.css` and `app/layout.tsx`.
    - Create `components/badgeState.ts` with the 14-day UI constant (emerald above 14 days, amber at 14 or fewer, muted when expired) and a server component `components/CountdownBadge.tsx` that shows an "estimated" marker when `is_estimated` is true.
    - Design section: Server and client component split (Theme).
    - _Requirements: 2.2_

  - [x] 6.3 Implement the client components `DropZone`, `SimulateEmailButton`, and `LiveRefresh`
    - Create `components/DropZone.tsx` (drag events and `fetch` to `/api/ingest/upload`, per-file result display, Lucide icons).
    - Create `components/SimulateEmailButton.tsx` with a payload builder in `components/simulateEmailPayload.ts` that sets a new `receivedAt` and a different order number on every click.
    - Create `components/LiveRefresh.tsx`. It polls `/api/vault/version` every 3 s and calls `router.refresh()` when the value changes.
    - _Requirements: 1.3, 1.1_

  - [x] 6.4 Implement the `AskBar` client component
    - Create `components/AskBar.tsx`. It posts to `/api/ask`, renders the answer, the echoed filter, and the citations with receipt links (`/receipts/<id>`), and shows the `not_found` message and error states.
    - _Requirements: 3.2_

  - [x] 6.5 Implement `ReceiptCard` and the vault dashboard page
    - Create `components/ReceiptCard.tsx` (server component) showing merchant, date, `formatMoney` total, countdown badges for return and warranty, a review state for `needs_review`, and a price-hike marker.
    - Create `app/page.tsx` with `export const dynamic = 'force-dynamic'`. It renders the open-alerts panel (price hikes, review, return and warranty), the receipt grid, `DropZone`, `SimulateEmailButton`, `LiveRefresh`, and `AskBar`.
    - _Requirements: 1.3, 2.2, 2.3, 3.2_

  - [x] 6.6 Implement the receipt detail page
    - Create `app/receipts/[id]/page.tsx` (server component, `force-dynamic`, `notFound()` for an unknown id). Show line items, tax, tip, total, the balance delta, review reasons, deadlines with estimated labels, the price-hike delta and prior receipt link, and `.ics` download links for return, warranty, and all.
    - _Requirements: 2.1, 2.2, 2.3, 3.1_

  - [x] 6.7 Implement seed data and run it on first connection
    - Create `lib/db/seed.ts` following the design's Seed data note exactly. When `receipts` is empty it inserts 4 rows with `source = 'seed'`: the electronics purchase with a printed warranty, the restaurant split bill, the earlier streaming invoice, and the latest streaming invoice (the hike). The earlier invoice is inserted first. The row count is not changed.
    - Each row goes through `persistReceipt()` with a `file_sha256` computed from the fixture's canonical text.
    - Call the seed from the singleton getter in `lib/db/connection.ts` after migrations, never from the factory that `freshDb()` uses, and never when `receipts` already has rows.
    - Design section: Seeding, Seed data note.
    - _Requirements: 2.1, 2.2, 2.3_

  - [x] 6.8 Write the seed integration test
    - Create `test/integration/seed.test.ts`. It asserts that seeding an empty database produces exactly 4 rows covering the 3 steering scenarios, that the earlier invoice has `is_recurring = 0` and no alert, that the later streaming invoice has `is_recurring = 1`, `price_hike_detected = 1`, and exactly one `price_hike` alert with `delta_minor = 1799 - 1549 = 250` (when the fixtures use USD 15.49 and 17.99), and that running the seed a second time adds no rows.
    - _Requirements: 2.1, 2.2, 2.3_

  - [x] 6.9 Write example unit tests for the badge rule and the email payload builder
    - Create `test/unit/ui/badgeState.test.ts` (15 days is emerald, 14 is amber, 0 is amber, negative is muted).
    - Create `test/unit/ui/simulateEmailPayload.test.ts` (two calls produce different bodies and `receivedAt` values, and the payload passes the email route's zod schema).
    - _Requirements: 1.3, 2.2_

  - [x]* 6.10 Write component render smoke tests
    - Create `test/unit/ui/render.test.ts`. It uses `react-dom/server` `renderToString` to render `ReceiptCard` and `CountdownBadge` for a normal, estimated, review-needed, and price-hike receipt.
    - _Requirements: 2.2, 2.3_

  - [x] 6.11 Checkpoint - end of Wave 6
    - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Wave 7: Final verification
  - [x] 7.1 Write the end-to-end integration test
    - Create `test/integration/end-to-end.test.ts` using a temp inbox directory and an in-memory database. Start the watcher, drop the electronics fixture, wait for the receipt, then assert the stored deadlines, fetch the single-receipt `.ics`, and call `answerQuestion` for the warranty expiry. Assert that the answer cites the stored receipt id and amount.
    - Drop the same bytes again and assert that no new row exists. Ingest the two streaming fixtures and assert one `price_hike` alert.
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 2.3, 3.1, 3.2_

  - [x] 7.2 Add typecheck and CI scripts and fix type errors
    - Add `package.json` scripts `typecheck` (`tsc --noEmit`) and `test:ci` (`FC_RUNS=500 vitest --run --coverage`). Fix any type errors in strict mode and confirm that `next build` compiles.
    - _Requirements: 1.1, 1.3_

  - [x] 7.3 Verify coverage thresholds at 500 property runs
    - Run `npm run test:ci`. If a Vitest coverage threshold fails, add example-based tests for the uncovered `lib/deadlines`, `lib/ics`, `lib/extraction/money.ts`, `lib/recurring`, other `lib/`, or route handler branches until the thresholds pass. Do not lower thresholds or the property run count.
    - Verified with matching `vitest` 4.1.12 and `@vitest/coverage-v8` 4.1.12: `npm run test:ci` passes all 45 files and 849 tests at `FC_RUNS=500`, including the configured coverage thresholds.
    - _Requirements: 2.1, 2.2, 2.3, 3.1, 3.2_

  - [x] 7.4 Final checkpoint - Ensure all tests pass
    - Ensure all tests pass, ask the user if questions arise.

## Notes

- Property tests P1 to P6 are required. They are never marked optional and each has its own task.
- Tasks marked with `*` are optional extra example-based unit tests only.
- Integration tests use in-memory SQLite (`:memory:`) and `fs.mkdtemp` temp directories. SQLite, migrations, hashing, parsers, deadlines, ICS, and persistence are never mocked.
- The clock, the OCR engine, and the vision and LLM providers are faked at the edges only.
- Each task references requirement numbers from `requirements.md` and the design section it implements.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5"] },
    { "id": 3, "tasks": ["1.6"] },
    { "id": 4, "tasks": ["2.1", "2.4"] },
    { "id": 5, "tasks": ["2.2", "2.3", "2.5"] },
    { "id": 6, "tasks": ["2.6"] },
    { "id": 7, "tasks": ["2.7", "2.8", "2.9"] },
    { "id": 8, "tasks": ["2.10"] },
    { "id": 9, "tasks": ["3.1", "3.2", "3.7"] },
    { "id": 10, "tasks": ["3.3"] },
    { "id": 11, "tasks": ["3.4"] },
    { "id": 12, "tasks": ["3.5", "3.6"] },
    { "id": 13, "tasks": ["3.8"] },
    { "id": 14, "tasks": ["3.9", "3.10", "3.11", "3.12", "3.15"] },
    { "id": 15, "tasks": ["3.13", "3.14", "3.16"] },
    { "id": 16, "tasks": ["3.17"] },
    { "id": 17, "tasks": ["4.1"] },
    { "id": 18, "tasks": ["4.2", "4.3", "4.4", "4.5"] },
    { "id": 19, "tasks": ["4.6", "4.7", "4.8", "4.10"] },
    { "id": 20, "tasks": ["4.9"] },
    { "id": 21, "tasks": ["4.11"] },
    { "id": 22, "tasks": ["5.1", "5.2", "5.7"] },
    { "id": 23, "tasks": ["5.3", "5.6", "5.8"] },
    { "id": 24, "tasks": ["5.4", "5.5", "5.9"] },
    { "id": 25, "tasks": ["5.10", "5.11"] },
    { "id": 26, "tasks": ["5.12"] },
    { "id": 27, "tasks": ["5.13"] },
    { "id": 28, "tasks": ["6.1", "6.2", "6.3", "6.4", "6.7"] },
    { "id": 29, "tasks": ["6.5", "6.6", "6.8", "6.9"] },
    { "id": 30, "tasks": ["6.10"] },
    { "id": 31, "tasks": ["6.11"] },
    { "id": 32, "tasks": ["7.1", "7.2"] },
    { "id": 33, "tasks": ["7.3"] },
    { "id": 34, "tasks": ["7.4"] }
  ]
}
```
