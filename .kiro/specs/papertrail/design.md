# PaperTrail - Design

## Overview

PaperTrail is a local-first receipt, bill, and warranty vault. Documents arrive from a watched folder (`./inbox-drop`), a drag-and-drop upload, or a simulated email drop. Each document is hashed, deduplicated, extracted deterministically, validated, and stored in SQLite. The web UI reads from SQLite.

Design constraints, taken from `.kiro/steering/rules.md` and `requirements.md`:

- **Stack:** Next.js 15 (App Router, React 19, TypeScript `strict`), Tailwind CSS, Lucide icons, `better-sqlite3`, `chokidar`. The app runs offline with no external services.
- **No invented data:** an unreadable field is `null` and the receipt gets `needs_review = 1`. Prices, taxes, and dates are never estimated.
- **Money:** every amount is an integer in minor units (`*_minor`), never a float.
- **Estimated deadlines:** return windows (30 days) and warranties (365 days) are defaulted only when the document says "standard" or the term is unprinted. Those deadlines carry `is_estimated`. Deadline calculation is covered under Deadline Calculation Module.
- **Deterministic first:** the same bytes always produce the same extraction result. OCR or vision is a fallback tier only.

## Architecture

### Folder layout

```
papertrail/
├── inbox-drop/                  # watched folder; .failed/ holds quarantined files
├── data/                        # git-ignored: papertrail.db, vault/<sha256>.<ext>
├── instrumentation.ts           # root file; exports register(), starts the watcher once per server process
├── next.config.mjs              # serverExternalPackages: ['better-sqlite3', 'chokidar']
├── app/
│   ├── layout.tsx               # dark theme shell
│   ├── page.tsx                 # vault dashboard (server component)
│   ├── receipts/[id]/page.tsx   # receipt detail (server component)
│   └── api/
│       ├── ingest/upload/route.ts   # POST multipart
│       ├── ingest/email/route.ts    # POST JSON (simulated email)
│       ├── vault/version/route.ts   # GET change counter for live refresh
│       ├── receipts/[id]/calendar.ics/route.ts  # GET .ics for one receipt
│       ├── calendar.ics/route.ts    # GET .ics with every deadline (bulk)
│       └── ask/route.ts             # POST Ask My Drawer
├── lib/
│   ├── config.ts  # environment settings (INBOX_DIR, DB_PATH, thresholds)
│   ├── db/        # connection.ts, migrate.ts, migrations/*.sql, queries.ts, seed.ts
│   ├── ingest/    # ingestFile.ts, persistReceipt.ts, quarantine.ts, vault.ts, hash.ts
│   ├── extraction/# detectType.ts, normalizeText.ts, parsers/, extract.ts, ocr.ts, vision.ts, money.ts, confidence.ts, schema.ts, types.ts
│   ├── watcher/   # startWatcher.ts
│   ├── deadlines/ # index.ts: deadline arithmetic
│   ├── ics/       # escape.ts, fold.ts, build.ts
│   ├── recurring/ # normalize.ts, detect.ts, threshold.ts: price-hike detection
│   └── ask/       # parseQuestion.ts, retrieve.ts, answer.ts, verify.ts
└── components/
    ├── DropZone.tsx             # client
    ├── SimulateEmailButton.tsx  # client
    ├── LiveRefresh.tsx          # client
    ├── AskBar.tsx               # client
    ├── CountdownBadge.tsx       # server
    └── ReceiptCard.tsx          # server
```

### Server and client component split

- **Server components** (`page.tsx`, `ReceiptCard`, `CountdownBadge`) read SQLite through `lib/db/queries.ts`. No receipt data crosses to the browser as JSON except through props. Pages use `export const dynamic = 'force-dynamic'`. In Next.js 15, `params` and `searchParams` are Promises, so a dynamic page such as `app/receipts/[id]/page.tsx` is an `async` component that awaits both (see Next.js 15 conventions below).
- **Client components** exist only where the browser is needed: `DropZone` (drag events and `fetch` to the upload API), `SimulateEmailButton` (posts a canned email payload), `LiveRefresh` (polls `/api/vault/version` every 3 s and calls `router.refresh()` when the counter changes, so files ingested by the watcher appear without a manual reload), and `AskBar` (posts the question to `/api/ask` and renders the cited answer).
- **Route handlers** all set `export const runtime = 'nodejs'` because `better-sqlite3` and `fs` are unavailable on the edge runtime. Next.js 15 does not cache `GET` route handlers by default, so the polling and calendar routes need no `dynamic` or `revalidate` override to stay fresh.
- **Theme:** the "Paper Graveyard to Living Vault" dark palette lives in the Tailwind config. `CountdownBadge` renders emerald when more than 14 days remain, amber at 14 days or fewer, and a muted state once expired. The 14-day cutoff is a UI constant, not stored data.

### Next.js 15 conventions

- **`next.config.mjs`:** native packages are kept out of the server bundle with the stable top-level option. No `experimental` block is used (no `experimental.instrumentationHook`, no `experimental.serverComponentsExternalPackages`).

```js
/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['better-sqlite3', 'chokidar'],
};
export default nextConfig;
```

- **`instrumentation.ts`** sits at the repository root and is stable in Next.js 15, so it needs no config flag. It exports `register()` and starts the watcher only in the Node.js runtime.

```ts
// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startWatcher } = await import('./lib/watcher/startWatcher');
    startWatcher();
  }
}
```

- **Dynamic route handlers** (`app/api/receipts/[id]/...`, including `app/api/receipts/[id]/calendar.ics/route.ts`) receive `params` as a Promise and must await it.

```ts
// app/api/receipts/[id]/calendar.ics/route.ts
export const runtime = 'nodejs';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  // validate id against ^[1-9][0-9]{0,15}$, then read SQLite
}
```

- **Dynamic Server Component pages** await both props: `{ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }`, then `const { id } = await params;` and `const query = await searchParams;`.
- **Caching:** `GET` route handlers are not cached by default in Next.js 15. Pages that read SQLite still set `dynamic = 'force-dynamic'`.

### Ingestion flow

```mermaid
flowchart LR
    A[inbox-drop file<br/>chokidar add] --> D[ingestFile]
    B[POST /api/ingest/upload<br/>multipart] --> D
    C[POST /api/ingest/email<br/>JSON] --> D
    D --> E[SHA-256 of bytes]
    E --> F{hash already<br/>in receipts?}
    F -- yes --> G[return duplicate<br/>existing receiptId]
    F -- no --> H[detect type]
    H --> I[deterministic parser]
    I --> J{confidence >= 80<br/>and balanced?}
    J -- no, image or PDF --> K[OCR / vision fallback]
    K --> L[zod validation]
    J -- yes, or text source --> L
    L -- structural failure --> Q[quarantine to .failed<br/>status failed]
    L -- ok or semantic issues --> M[(SQLite transaction<br/>receipt + line_items + alerts)]
    M --> N[Server components UI]
```

---

## Data Models

The SQLite schema below holds `receipts`, `line_items`, and `alerts`.

### Library, pragmas, migrations

- **Library:** `better-sqlite3`. It is synchronous, has no server process, and supports real transactions through `db.transaction()`. Prisma was rejected because it adds a generated client and an engine binary, and it cannot express the `typeof()` CHECK constraints below without raw SQL.
- **Location:** `./data/papertrail.db`, overridable with `PAPERTRAIL_DB_PATH`.
- **Pragmas set on every connection:** `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = NORMAL`, `busy_timeout = 5000`. WAL lets the route handlers read while the watcher writes.
- **Connection:** one module-level singleton stored on `globalThis` so Next.js dev reloads do not leak handles.
- **Migrations:** ordered, forward-only SQL files in `lib/db/migrations/` (`0001_init.sql`, ...). `migrate.ts` reads `PRAGMA user_version`, applies each pending file inside one transaction, then sets `user_version`. It runs once at connection creation.
- **Seeding:** when `receipts` is empty, `seed.ts` inserts the 3 sample receipts (electronics warranty, streaming bill with a price hike, restaurant split bill) plus the one earlier streaming invoice the price hike needs (see Seed data note under Price-Hike Detection). Seeding runs from the singleton connection getter after migrations, and never from the connection factory that tests use for `:memory:` databases, so test databases start empty. The seed rows go through the same `persistReceipt()` function as real ingests, with `source = 'seed'` and a `file_sha256` computed from each fixture's canonical text. The seed receipts are therefore subject to the same validation as real ones.

### Money convention

Each receipt stores `currency` (ISO 4217 alpha-3) and `minor_unit_exponent` (digits after the decimal point: 2 for USD/EUR/INR, 0 for JPY/KRW, 3 for KWD/BHD). Amounts are integers scaled by `10^minor_unit_exponent`. The exponent comes from a static ISO 4217 table in `lib/extraction/money.ts`, never from the text being parsed. Every `*_minor` column has `typeof(col) = 'integer'` in its CHECK. SQLite's INTEGER affinity would otherwise accept `12.5` as a REAL, so the CHECK is what actually enforces integers.

### DDL (`0001_init.sql`)

```sql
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
```

### Balance invariant

The invariant is `SUM(line_items.amount_minor) + COALESCE(tax_minor,0) + COALESCE(tip_minor,0) = total_minor`. AC 2.1 permits a ±1 minor unit difference, so the stored `balance_delta_minor` must satisfy `-1 <= delta <= 1`. An exact match has `delta = 0`. A `null` tax or tip counts as 0 in the sum. If the balance fails while either is `null`, the review reason is `tax_or_tip_unreadable`.

**Null total:** when `total_minor` is `null` there is no total to balance against. `persistReceipt()` stores `balance_delta_minor = 0` as a placeholder (not a measured difference), `needs_review = 1` with the reason `total_unreadable`, and `confidence = 0`. The `balance_mismatch` and `tax_or_tip_unreadable` reasons are not evaluated for that receipt. The placeholder is never compared with a computed delta, because `v_receipt_balance` excludes rows with a null total. The table CHECK `total_minor IS NOT NULL OR (needs_review = 1 AND balance_delta_minor = 0 AND confidence = 0)` rejects any other combination.

SQLite CHECK constraints cannot aggregate across tables, so enforcement has two layers:

1. `persistReceipt()` computes the delta from the validated line items inside the insert transaction and writes it to `balance_delta_minor`. The table CHECK rejects an unflagged row whose delta is outside ±1.
2. A verification view recomputes the delta independently, so tests and an integrity check can compare it with the stored value:

```sql
CREATE VIEW v_receipt_balance AS
SELECT r.id,
       r.total_minor - (COALESCE(SUM(li.amount_minor),0) + COALESCE(r.tax_minor,0) + COALESCE(r.tip_minor,0))
         AS computed_delta_minor,
       r.balance_delta_minor AS stored_delta_minor
FROM receipts r LEFT JOIN line_items li ON li.receipt_id = r.id
WHERE r.total_minor IS NOT NULL
GROUP BY r.id;
```

### Deduplication flow (AC 1.2)

1. `ingestFile()` computes `sha256(bytes)` over the exact file bytes. For an email body with no attachment, the bytes are the UTF-8 body.
2. **Fast path:** `SELECT id FROM receipts WHERE file_sha256 = ?`. If a row exists, return `{ status: 'duplicate', receiptId: <existing id> }` and skip extraction. No write happens.
3. **Race-safe path:** inside the persist transaction, run `INSERT INTO receipts (...) VALUES (...) ON CONFLICT(file_sha256) DO NOTHING RETURNING id`. If no row is returned, another ingest won the race. The transaction rolls back, so no `line_items` or `alerts` rows are written. The caller then gets `{ status: 'duplicate', receiptId }` by looking up the hash again.
4. A duplicate is not an error. The caller receives HTTP 200 (upload and email) or a log line (watcher), and a duplicate never creates or modifies rows.
5. Because `ignoreInitial: false` reprocesses every file in `inbox-drop` on each start, this dedup is what makes restarts idempotent.

---

## Components and Interfaces

The watcher, the ingestion API, and the extraction pipeline.

### Watcher and Ingestion

#### Watcher service (`lib/watcher/startWatcher.ts`)

**Hosting choice: Next.js instrumentation hook, not a separate process.**

- The root `instrumentation.ts` exports `register()`. When `process.env.NEXT_RUNTIME === 'nodejs'`, it dynamically imports `startWatcher()` (see Next.js 15 conventions).
- Rationale: the app must work with one command (`npm run dev` or `npm start`) and no setup. A separate process needs a second command or a process manager, and it would open the same SQLite file from two processes. WAL tolerates that, but it adds failure modes without a benefit here.
- Costs: the watcher dies with the server. This is acceptable for a local single-user app. In Next.js 15, `instrumentation.ts` is stable, so no experimental flag is needed.
- **Singleton guard:** `globalThis.__papertrailWatcher` holds the `FSWatcher`. `startWatcher()` returns the existing instance if set, so dev hot reloads and repeated `register()` calls never create a second watcher.
- **Shutdown:** `SIGINT` and `SIGTERM` call `watcher.close()`.

```ts
chokidar.watch(INBOX_DIR, {
  persistent: true,
  ignoreInitial: false,                    // process files already in the folder at startup
  depth: 0,                                // top level only; .failed/ is never scanned
  awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
  ignored: (p) => {
    const base = path.basename(p);
    return base.startsWith('.') ||                         // dotfiles, .failed/, .DS_Store
           /(~|\.(tmp|part|crdownload|swp))$/i.test(base); // editor and download temp files
  },
}).on('add', (file) => queue.push(file));
```

- **Latency (AC 1.1):** `awaitWriteFinish` with a 500 ms threshold and 100 ms poll emits `add` about 0.6 s after the last write, within the 2 s requirement. Extraction is triggered at that point. Extraction time itself is not part of the detection window.
- **Extension filter:** in the `add` handler, accept only `.pdf`, `.png`, `.jpg`, `.jpeg` (case-insensitive). Other files are logged and left untouched. The filter is in the handler because chokidar's `ignored` also sees directories.
- **Serialization:** `add` events go through an in-process queue with concurrency 1. SQLite has one writer and OCR is CPU-heavy, so parallel ingestion gains little.
- **Files stay in place** after success. Dedup makes reprocessing harmless.
- **Transient errors** (`SQLITE_BUSY`, OCR worker crash) are retried twice with 500 ms and 1500 ms backoff before quarantine.

#### Shared ingestion function

Every entry point calls one function, so the watcher, the upload API, and the email API behave identically.

```ts
// lib/ingest/ingestFile.ts
import type { Database } from 'better-sqlite3';
import { getDb } from '@/lib/db/connection';

export interface IngestInput {
  bytes: Buffer;
  filename: string;
  source: 'watcher' | 'upload' | 'email' | 'seed';
  sourceMeta?: { path?: string; email?: { from: string; subject: string; receivedAt?: string } };
  db?: Database;               // optional injected handle; defaults to the singleton getDb()
}

export type IngestStatus = 'created' | 'needs_review' | 'duplicate' | 'rejected' | 'failed';

export interface IngestResult {
  filename: string;
  status: IngestStatus;        // rejected = unsupported type or too large; failed = unprocessable
  sha256: string | null;
  receiptId: number | null;    // existing id when duplicate
  reasons: string[];           // review reasons, or the rejection/failure cause
}

export function ingestFile(input: IngestInput): Promise<IngestResult>;
```

**Database injection:** `db` defaults to `getDb()`, the singleton getter in `lib/db/connection.ts` that runs migrations and seeds. When `db` is passed, `ingestFile()`, `persistReceipt(db, ...)`, and the recurring and ask functions (`lib/recurring`, `answerQuestion(db, ...)`) all use that handle and never touch the singleton. Tests and Property 3 pass an in-memory database from the `:memory:` connection factory (the one behind `freshDb()`), which is migrated but never seeded, so each test starts empty.

`ingestFile()` rejects bytes over `MAX_INGEST_BYTES` (10 MB), then hashes, checks for a duplicate, detects the type, extracts, validates, copies the bytes to `data/vault/<sha256>.<ext>`, and persists in one transaction. It never throws for bad input. It returns an `IngestResult`. It throws only for programmer errors.

#### API: `POST /api/ingest/upload` (AC 1.3, drag-and-drop)

- **Request:** `multipart/form-data` with one or more `files` parts. Accepted types: PDF, PNG, JPEG, detected from magic bytes, not the extension or the declared MIME type.
- **Response body (all success and mixed outcomes):** `{ "results": IngestResult[] }`, one entry per file in request order.

| Condition | Status |
|---|---|
| At least one file `created` or `needs_review` | 201 |
| Every file `duplicate` | 200 |
| Every file `rejected` or `failed` | 422 |
| Not `multipart/form-data`, or no `files` part | 400 |
| Request body over 10 MB per file | 413 (reported per file as `rejected` when the multipart parse succeeds) |
| Unexpected exception | 500 `{ "error": "internal_error" }` |

#### API: `POST /api/ingest/email` (AC 1.3, simulated email)

```ts
interface EmailIngestRequest {
  from: string;                 // required, non-empty
  subject: string;              // required
  body: string;                 // required (may be empty if attachments exist)
  bodyFormat?: 'text' | 'html'; // default 'text'
  receivedAt?: string;          // ISO 8601, optional
  attachments?: { filename: string; contentType: string; contentBase64: string }[];
}
// 200 / 201 / 422 with the same { results: IngestResult[] } shape as upload
```

- The body is validated with zod. Invalid JSON or schema violations return 400 with `{ "error": "invalid_request", "issues": [...] }`.
- Each attachment (PDF, PNG, JPEG) becomes a separate `ingestFile()` call with `source: 'email'`. Invalid base64 gives a `rejected` result for that attachment only.
- The body is ingested as its own document (UTF-8 bytes, filename `email-<sha8>.txt` or `.html`) only when it is non-empty. If the deterministic parser finds no receipt data in the body and attachments exist, the body result is `rejected` with reason `no_receipt_in_body`, and the attachments decide the response status. `from` and `subject` are stored in `source_meta` for audit and are never used to fill extraction fields.
- The `SimulateEmailButton` posts a canned payload, with a new `receivedAt` and a body that differs by order number on each click. Clicking twice therefore creates two receipts, and a second identical payload is a duplicate.


---

### Deterministic Extraction Pipeline

Implemented in `lib/extraction/` and invoked from `ingestFile()`. Stages run in this order.

#### (a) Detect type

`detectType(bytes)` checks magic bytes in this order: `%PDF-` (PDF), `89 50 4E 47` (PNG), `FF D8 FF` (JPEG). Otherwise, if the bytes decode as valid UTF-8 without NUL bytes, the type is `html` when the text contains `<html` or `<body` within the first 2 KB, else `text`. Anything else is `rejected` with reason `unsupported_type`. The file extension is used only for the stored filename.

#### (b) Deterministic parser

- Parsers are pure functions: `(text: string, ctx) => ParsedReceipt`. No network, clock, randomness, or LLM. The same input produces the same output.
- **Inputs:** `text` and `email` documents use their decoded text. `html` is converted to text by a fixed tag-stripping routine that keeps line breaks for `<br>`, `<tr>`, `<p>`, and `<li>`. PDFs with an embedded text layer use the extracted text, so they stay deterministic and skip OCR.
- **Method:** an ordered list of template parsers (for example `genericPos`, `restaurantSplit`, `subscriptionInvoice`), each a set of anchored regexes for merchant, date, line items, subtotal/tax/tip/total labels, and return/warranty phrases. The first template that reaches the highest confidence wins. Ties go to the earlier template in the list. This is how determinism is preserved.
- **Fields not found are `null`.** The parser never fills a gap from context, defaults, or a previous receipt.
- **Provenance rule:** every extracted amount and date records the source substring it came from (`provenance` array, kept in memory and written to `source_meta` for debugging). A value without a source substring is discarded before validation.

#### (c) OCR / vision fallback

Applies only to PDFs with no text layer and to images.

1. **OCR tier (default, offline):** `tesseract.js` produces text, and that text goes through the same deterministic parser from stage (b). The result is tagged `extraction_method = 'ocr'`.
2. **Vision tier (optional):** used only when a vision provider is configured through environment variables and the OCR result still fails the fallback rule below. Its output is tagged `'vision'`. It must return strict JSON in the `ExtractedReceipt` shape, with `null` for any unreadable field. If no provider is configured, this tier is skipped and the OCR result is kept with whatever flags it has.
3. **Trigger rule:** run the next tier when `confidence < CONFIDENCE_THRESHOLD` (default 80) or the balance invariant fails. A `null` `total_minor` forces `confidence = 0` (see the confidence score), which is below the threshold, so the OCR or vision fallback runs whenever a next tier is available. This applies to stage (b) on image or PDF input, and to the OCR tier before the vision tier. Text, HTML, and email sources never use fallback. They go directly to validation and get `needs_review` if they score low.
4. **Tier selection:** keep the result with the higher confidence. On a tie, keep the earlier tier. A vision result is always stored with `needs_review = 1` unless its balance is exact (`delta = 0`). The exact balance is an independent cross-check that vision did not invent the numbers. A vision result with a `null` total has no cross-check (its stored delta 0 is only the placeholder), so it stays flagged `total_unreadable`.

**Confidence score** (integer 0-100, deterministic):

| Component | Points |
|---|---|
| `merchant` non-null | 20 |
| `purchase_date` valid and non-null | 20 |
| `total_minor` non-null | 25 |
| `currency` non-null | 5 |
| At least one line item | 10 |
| Balance delta within ±1 | 20 |

**Null total rule:** when `total_minor` is `null`, `computeConfidence()` returns 0 regardless of the other components. The "balance delta within ±1" 20 points cannot be earned without a total, because there is nothing to compare the sum against. The forced 0 is below `CONFIDENCE_THRESHOLD` (80), so it triggers the fallback tiers in rule 3 below. Text, HTML, and email sources have no fallback and are stored with `needs_review = 1`.

#### (d) Structured validation (zod)

All extractor output, from any tier, passes through `ExtractedReceiptSchema` before any database write.

```ts
// lib/extraction/types.ts
export type ReviewReason =
  | 'missing_merchant' | 'missing_purchase_date' | 'total_unreadable' | 'missing_currency'
  | 'currency_ambiguous' | 'tax_or_tip_unreadable' | 'balance_mismatch' | 'low_confidence'
  | 'amount_unparseable' | 'vision_unverified';

export interface ExtractedLineItem {
  description: string;
  quantity: number;            // positive integer
  amount_minor: number;        // safe integer; negative for discounts
}

export interface ExtractedReceipt {
  merchant: string | null;
  purchase_date: string | null;           // 'YYYY-MM-DD', a real calendar date
  currency: string | null;                // ISO 4217 alpha-3
  minor_unit_exponent: number | null;     // derived from the currency table
  line_items: ExtractedLineItem[];
  tax_minor: number | null;
  tip_minor: number | null;
  total_minor: number | null;
  return_window: { days: number; is_estimated: boolean } | null;  // printed, or "standard" wording only
  warranty: { days: number; is_estimated: boolean } | null;
  is_recurring: boolean;
  extraction_method: 'deterministic' | 'ocr' | 'vision';
  confidence: number;                     // integer 0-100
  needs_review: boolean;
  review_reasons: ReviewReason[];
}
```

```ts
// lib/extraction/schema.ts (shape only)
const Minor = z.number().int().safe();
const Iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isRealCalendarDate);

export const ExtractedReceiptSchema = z.object({
  merchant: z.string().trim().min(1).nullable(),
  purchase_date: Iso.nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  minor_unit_exponent: z.number().int().min(0).max(4).nullable(),
  line_items: z.array(z.object({
    description: z.string().trim().min(1),
    quantity: z.number().int().positive(),
    amount_minor: Minor,
  })),
  tax_minor: Minor.nonnegative().nullable(),
  tip_minor: Minor.nonnegative().nullable(),
  total_minor: Minor.nonnegative().nullable(),
  // ...remaining fields as in ExtractedReceipt
}).strict();
```

`validateExtraction()` works in two tiers.

- **Structural failure (hard):** `.safeParse()` fails. Examples are a float amount, a malformed or impossible date, a non-ISO currency, or an unknown key. The result is `failed` with the first zod issues in `reasons`, the file is quarantined, and nothing is stored.
- **Semantic failure (soft):** the shape is valid, but a rule fails. The rules are a null core field (`merchant`, `purchase_date`, `total_minor`, `currency`), a balance delta outside ±1, or confidence below the threshold. `validateExtraction()` sets `needs_review = true`, appends the matching `ReviewReason`s, and returns the receipt unchanged. A `null` `total_minor` is valid for the schema (`total_minor` is nullable), maps to `total_unreadable`, forces `confidence = 0`, and skips the balance rules. The balance delta is not measured, so the stored value is 0. It does not adjust, round, or "fix" any value. `persistReceipt()` stores it with `balance_delta_minor` set to the true difference and creates a `needs_review` alert. The UI shows the receipt in a review state, so an unbalanced total is always visible and never accepted silently.

#### Money parsing rules (`lib/extraction/money.ts`)

`parseMoney(raw: string, exponent: number): number | null` returns integer minor units. It uses no `parseFloat`, `Number()` on decimals, or floating-point arithmetic.

1. **Strip** currency symbols and codes (`$ € £ ₹ USD EUR INR`) and whitespace. Detect negative when the text has a leading `-`, is wrapped in parentheses, or ends with `-` or `CR`. Remove the sign before continuing. Anything left that is not a digit, `.`, or `,` returns `null`.
2. **Exponent 0** (JPY, KRW): all separators are grouping marks. Remove them. If a separator is followed by a digit count other than 3, return `null`.
3. **Exponent 2 or other, decimal separator:**
   - If both `.` and `,` appear, the last one is the decimal separator and the other is grouping.
   - If one separator type appears more than once, it is grouping, and there is no fractional part.
   - If one separator appears once and is followed by 1 to `exponent` digits, it is the decimal separator.
   - If one separator appears once and is followed by exactly 3 digits, it is grouping, unless `exponent = 3`. In that case the value is ambiguous and the result is `null`.
   - A separator followed by more digits than `exponent` that is not a grouping match returns `null`.
4. **Compute** with integer arithmetic only: `whole * 10^exponent + fractionPaddedRight(exponent)`, using `parseInt` on digit-only substrings. Padding a short fraction (`5.5` to `550` at exponent 2) is lossless and allowed. Reject any result that is not `Number.isSafeInteger`.
5. **Currency resolution:** an explicit ISO code in the document wins. Otherwise `€` maps to EUR, `£` to GBP, `₹` to INR, and `$` to USD. A `$` in a document that also contains another dollar-currency code (CAD, AUD, NZD, ...) takes that code. `¥` is ambiguous (JPY or CNY), so the result is `currency_ambiguous` with `currency = null` and `needs_review`. No locale or configuration default is applied.
6. Any `null` result from `parseMoney` for an amount that the text shows (the label is present but the value cannot be parsed) adds `amount_unparseable` and leaves that field `null`.

#### (e) Persist in a single transaction

`persistReceipt(db, validated, ctx)` runs inside `db.transaction()`:

1. `INSERT ... ON CONFLICT(file_sha256) DO NOTHING RETURNING id`. If there is no row, roll back and return `duplicate`.
2. Insert all `line_items` with their `position`.
3. Compute `balance_delta_minor` from the validated items and write it to the receipt row. The receipt `UPDATE` happens in the same transaction. When `total_minor` is `null`, write 0 instead.
4. If `needs_review`, insert a `needs_review` alert.
5. Deadlines and recurring detection: write the deadline columns and the `return_window` and `warranty_expiry` alerts (Deadline Calculation Module, rule 12), then run recurring-bill price-hike detection and write its alert (Price-Hike Detection). Both run inside this transaction, before commit. They are added to `persistReceipt()` in later implementation waves than steps 1 to 4 and 6.
6. Commit. Any exception rolls back the whole transaction. The caller then removes the copied vault file.

---

## Error Handling

- **Idempotency key:** the content hash. Re-posting the same file, restarting the app, or re-dropping the file never creates a second receipt.
- **Quarantine:** for `failed` results (structurally invalid extraction, unreadable PDF, unrecoverable OCR failure), `quarantine.ts` moves the source file into `inbox-drop/.failed/<sha8>-<filename>`. For upload and email sources it writes the bytes there. It also writes a sidecar `<name>.error.json` containing `{ reason, stage, at }`. `.failed/` is dot-prefixed, so the watcher ignores it and the same bad file is not retried in a loop. `rejected` files (wrong type or too large) are not quarantined for upload and email sources because the caller already has the error. A rejected file in `inbox-drop` is left in place and logged.
- **Needs review is not a failure.** A receipt with semantic problems is stored with `needs_review = 1` so the user can see it. Only structural failures are quarantined.
- **Atomicity:** persistence is one `db.transaction()`. A failure leaves no partial receipt, and the vault file copy is removed on rollback.
- **Extraction failures:** structural zod failures are `failed` and quarantined. Semantic failures are stored with `needs_review = 1`. See stage (d) of the extraction pipeline.
- **HTTP mapping:** status codes for the two ingest endpoints are listed in their contracts under Components and Interfaces.

---

## Price-Hike Detection

Runs in `persistReceipt()` step 5, inside the insert transaction, after the receipt row exists. Implemented in `lib/recurring/` (`normalize.ts`, `detect.ts`, `threshold.ts`). Satisfies AC 2.3.

### Migration `0002_recurring.sql` (additive; `0001` is unchanged)

```sql
ALTER TABLE receipts ADD COLUMN series_key TEXT;   -- merchant_key + '|' + item key; NULL when not computable
ALTER TABLE alerts   ADD COLUMN severity TEXT NOT NULL DEFAULT 'info'
                     CHECK (severity IN ('info','warning','critical'));
CREATE INDEX idx_receipts_series ON receipts (merchant_key, series_key, currency, purchase_date)
  WHERE series_key IS NOT NULL;
```

### Normalization

- **Merchant (`merchant_key`):** Unicode NFKC, lowercase, strip diacritics, replace every non-alphanumeric run with one space, trim, then drop trailing legal-suffix tokens (`inc`, `llc`, `ltd`, `corp`, `co`, `gmbh`). `"Netflix, Inc."` and `"NETFLIX INC"` both become `netflix`.
- **Item key:** the description of the line item with the largest `amount_minor` (ties go to the lowest `position`), normalized like a merchant, then with tokens removed that are digits only or a month name or abbreviation. `"Premium - Jan 2024"` and `"Premium - Feb 2024"` both become `premium`. A receipt with no line items gets an empty item key, so the series is merchant-only.
- `series_key = merchant_key + '|' + itemKey`. It is `NULL` when `merchant` is `null`, so a receipt with an unreadable merchant never joins a series.

### Recurrence and baseline

A new receipt `R` (`needs_review = 0`, non-null `purchase_date`, `total_minor > 0`) belongs to a recurring series when all of these hold.

1. **Prior occurrences:** at least 1 earlier row with the same `series_key` and `currency`, `needs_review = 0`, `total_minor > 0`, and `purchase_date` strictly before `R`'s. A series therefore needs at least 2 receipts, counting `R`. Rows on the same date as `R` are not priors.
2. **Interval pattern:** take the most recent prior `p1`. With one prior there is a single gap, `g = R - p1`, in days from `lib/deadlines.daysBetween`. The pattern holds when `g` falls inside one cadence band: weekly 6-8, monthly 27-33, quarterly 88-94, yearly 360-371. The band that contains `g` is the cadence of the series. The bands do not overlap, so at most one matches, and a gap outside every band (for example 14 or 60 days) is not recurring. Only the latest gap is checked. Older priors do not need to agree with it, because one skipped or late bill earlier in the history should not hide a later hike.
3. **Baseline** is `p1.total_minor`, the most recent prior total. After a hike the new price becomes the baseline, so the next unchanged bill does not alert again.

When the conditions hold, `persistReceipt()` sets `is_recurring = 1` on `R`. When no prior exists, or `g` is outside every band, nothing is flagged and `is_recurring` stays 0. A series that changes currency is a new series.

```sql
SELECT id, purchase_date, total_minor FROM receipts
WHERE merchant_key = :m AND series_key = :s AND currency = :c
  AND needs_review = 0 AND total_minor > 0
  AND purchase_date < :d AND id <> :id
ORDER BY purchase_date DESC, id DESC LIMIT 1;
```

### Threshold math (integers only)

AC 2.3 flags any increase in `total_minor`, so the default threshold is `PRICE_HIKE_THRESHOLD_PCT = 0`. It is an integer from 0 to 1000 read from the environment. An invalid value stops startup with a clear error and never falls back silently. No floats and no division appear in the decision. The product is computed with `BigInt` so it cannot exceed `Number.MAX_SAFE_INTEGER`.

```ts
// lib/recurring/threshold.ts
export function isPriceHike(oldMinor: number, newMinor: number, thresholdPct: number): boolean {
  if (![oldMinor, newMinor, thresholdPct].every(Number.isSafeInteger)) throw new RangeError('non-integer');
  if (oldMinor <= 0 || newMinor <= oldMinor) return false;          // an increase is required
  return BigInt(newMinor - oldMinor) * 100n >= BigInt(oldMinor) * BigInt(thresholdPct);
}
export function percentTenths(oldMinor: number, newMinor: number): number {  // display only: 161 = 16.1%
  return Number((BigInt(newMinor - oldMinor) * 1000n) / BigInt(oldMinor));    // floor
}
```

The delta stored in `price_hike_delta_minor` and `alerts.delta_minor` is exactly `newMinor - oldMinor`. `percentTenths` is used only to render the message.

### Writing the alert

`persistReceipt()` updates `receipts.price_hike_detected = 1` and `price_hike_delta_minor`, then upserts one alert:

```sql
INSERT INTO alerts (receipt_id, type, message, delta_minor, related_receipt_id, severity)
VALUES (:rid, 'price_hike', :msg, :delta, :priorId, :sev)
ON CONFLICT (receipt_id, type) DO UPDATE SET
  message = excluded.message, delta_minor = excluded.delta_minor,
  related_receipt_id = excluded.related_receipt_id, severity = excluded.severity
WHERE alerts.resolved_at IS NULL;
```

- **Dedup key:** `(receipt_id, 'price_hike')`, the existing `UNIQUE` constraint. Re-running detection leaves one row. A resolved alert is not reopened.
- **Message:** built from stored integers only, for example `Premium: USD 15.49 -> USD 17.99 (+USD 2.50, +16.1%)`.
- **Out-of-order ingest:** after inserting `R`, the nearest later occurrence in the same series is re-evaluated against its new `p1`. Its flag and alert are upserted, or cleared (`price_hike_detected = 0`, alert deleted) when it no longer qualifies. Because 1 prior is enough, a later receipt that had no prior before `R` can now qualify and gain an alert.
- **Seed data:** the streaming sample needs 1 earlier invoice to satisfy the 1-prior rule. See the Seed data note below.

### Seed data note

`.kiro/steering/rules.md` asks for "3 realistic sample receipts (electronics warranty, recurring streaming bill with price hike, restaurant split bill)". Detection compares a receipt with an earlier receipt of the same series, so a price hike cannot exist in a single row. The two requirements cannot both hold literally: 3 rows cannot contain a detected hike, and a detected hike needs a 4th row. This design keeps the hike detectable through the real detection path and uses the fewest rows that allow it.

- **Resolution:** the seed inserts 4 rows, all with `source = 'seed'`. Three are the sample receipts from the steering file: an electronics purchase with a printed warranty, a restaurant split bill, and the latest streaming invoice, which carries the price hike. The fourth row is the one earlier invoice from the same streaming merchant and item, dated 27-33 days before the latest one (for example USD 15.49, then USD 17.99). It is supporting history, not a fourth scenario.
- **Behavior:** the earlier invoice is the first of its series, so it has `is_recurring = 0` and no alert. The latest invoice gets `is_recurring = 1`, `price_hike_detected = 1`, and exactly one `price_hike` alert. The earlier invoice is inserted first so the dated order matches ingest order.
- **Trade-off:** the dashboard shows 4 cards on first launch instead of 3. Two alternatives were rejected. Seeding only 3 rows leaves no price hike on first launch. Marking the hike from a "previous price" on a single invoice would bypass AC 2.3 and the vault's own detection. If an exact count of 3 visible cards matters more than a live hike, the earlier invoice would need a hidden flag. That needs a schema column that no requirement asks for, so it is not designed here.

### Severity

| Alert type | Severity | Rule |
|---|---|---|
| `price_hike` | `critical` | `delta * 100 >= old * 20` (an increase of 20% or more; `PRICE_HIKE_CRITICAL_PCT`, a design constant not taken from the requirements) |
| `price_hike` | `warning` | any other increase |
| `needs_review` | `warning` | always |
| `return_window`, `warranty_expiry` | `info` stored | The urgency badge is computed at read time from days remaining (emerald above 14 days, amber at 14 or fewer), because it changes daily. |

---

## Deadline Calculation Module

`lib/deadlines/index.ts` is a pure module with no imports, no clock, and no `Date`. All arithmetic is on `YYYY-MM-DD` strings and integer day counts, so there is no timezone drift. It satisfies AC 2.2.

### Types and signatures

```ts
export type DateOnly = string;                       // 'YYYY-MM-DD', years 0001-9999
export type TermUnit = 'days' | 'months' | 'years';
export interface Term { value: number; unit: TermUnit }          // value: integer >= 1
export type TermSource = 'printed' | 'standard' | 'unprinted' | 'none';
export interface TermSpec { source: TermSource; term?: Term }    // term required when source = 'printed'
export interface Deadline { date: DateOnly; days: number; is_estimated: boolean }
export interface Deadlines { return: Deadline | null; warranty: Deadline | null }

export const DEFAULT_RETURN_DAYS = 30;
export const DEFAULT_WARRANTY_DAYS = 365;

export function isLeapYear(year: number): boolean;
export function daysInMonth(year: number, month: number): number;       // month 1-12
export function parseDateOnly(s: string): { y: number; m: number; d: number } | null;  // strict, real dates only
export function toDayNumber(s: DateOnly): number;        // days since 1970-01-01; throws RangeError if invalid
export function fromDayNumber(n: number): DateOnly;
export function addDays(s: DateOnly, n: number): DateOnly;
export function addMonths(s: DateOnly, n: number): DateOnly;
export function addYears(s: DateOnly, n: number): DateOnly;              // addMonths(s, 12 * n)
export function addTerm(s: DateOnly, t: Term): DateOnly;
export function daysBetween(from: DateOnly, to: DateOnly): number;      // to - from, signed
export function computeDeadlines(purchase: DateOnly | null, ret: TermSpec, warranty: TermSpec): Deadlines;
export function reminderDate(deadline: DateOnly, leadDays?: number): DateOnly;   // default 3 (AC 3.1)
```

### Rules

1. **Leap year:** `y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)`. So 1900 is not a leap year, 2000 is, 2100 is not.
2. **Day counts:** `toDayNumber` and `fromDayNumber` use the civil-from-days algorithm (integer division and modulo only). `addDays(s, n) = fromDayNumber(toDayNumber(s) + n)`. This handles the Dec 31 rollover: `2023-12-31 + 1 day = 2024-01-01`.
3. **Months:** with month index `k = y * 12 + (m - 1) + n`, the target is `y' = floor(k / 12)`, `m' = k mod 12 + 1`, and `d' = min(d, daysInMonth(y', m'))`. So `2024-01-31 + 1 month = 2024-02-29`, `2023-01-31 + 1 month = 2023-02-28`, and `2023-12-31 + 1 month = 2024-01-31`.
4. **Years:** `n` years is `12 * n` months. `2024-02-29 + 1 year = 2025-02-28`, and `2024-02-29 + 4 years = 2028-02-29`.
5. **No chaining:** a deadline is always computed once from `purchase_date`. Clamping is never applied twice, so `Jan 31 + 1 month + 1 month` is never used in place of `Jan 31 + 2 months`.
6. **Return window:** `purchase_date + N days`. The deadline is the last day on which a return is allowed (inclusive). A purchase on `2024-01-02` with a 30-day window ends `2024-02-01`.
7. **Warranty:** `addTerm(purchase_date, term)`. The date is the last day the warranty is valid.
8. **Defaults and `is_estimated`:**
   - `printed`: the term from the document is used, `is_estimated = false`.
   - `standard` (the document says "standard return policy" or similar without a number) and `unprinted` (nothing stated): the default is used, 30 days for returns and 365 days for warranty, and `is_estimated = true`.
   - `none` (the document says no returns or no warranty, or the template does not apply, as in restaurant and subscription templates): the result is `null`.
   - A template parser chooses `unprinted` only for retail purchase templates. It never uses a default on a template where a deadline makes no sense.
9. **Missing purchase date:** `purchase === null` returns `{ return: null, warranty: null }`. A purchase date is never estimated. The receipt already has `missing_purchase_date` and `needs_review`.
10. **Stored days:** `Deadline.days` is `daysBetween(purchase, date)`. It is exact for month and year terms. `ExtractedReceipt.return_window.days` and `warranty.days` hold this value, so `addDays(purchase, days)` reproduces `date`. `persistReceipt()` writes `return_window_days`, `return_deadline`, `return_window_is_estimated`, `warranty_days`, `warranty_expires_on`, and `warranty_is_estimated` from the result. The printed unit stays in the provenance entry.
11. **Bounds:** the parser rejects a printed term above 36500 days, 1200 months, or 100 years before calling the module, so that deadline stays `null` and the provenance records `term_out_of_range`. Out-of-range input that reaches the module throws `RangeError`.
12. **Alerts:** `persistReceipt()` inserts a `return_window` or `warranty_expiry` alert with `due_on` set to the deadline for each non-null deadline.

---

## .ics Generator

`lib/ics/` (`escape.ts`, `fold.ts`, `build.ts`) is a pure module that follows RFC 5545 and satisfies AC 3.1.

```ts
export type DeadlineKind = 'return' | 'warranty';
export interface IcsEvent {
  receiptId: number;
  kind: DeadlineKind;
  date: DateOnly;               // the deadline
  summary: string;
  description: string;
  isEstimated: boolean;
  dtstamp: string;              // 'YYYYMMDDTHHMMSSZ', the receipt's created_at in UTC
  alarmLeadDays: number | null; // null omits the VALARM
}
export function escapeText(s: string): string;
export function foldLine(line: string): string;      // returns the folded text, each physical line ends with CRLF
export function unfold(text: string): string;
export function buildCalendar(events: IcsEvent[]): string;   // throws RangeError on an empty list
```

### Rules

- **Line endings:** every line, including the last, ends with `\r\n`. No bare `\n` or `\r` appears anywhere in the output.
- **Folding:** a content line is at most 75 octets, excluding the CRLF. A continuation line starts with one space, which counts toward its 75. The splitter walks code points (`Array.from`) and measures `Buffer.byteLength`, so it never splits a multi-byte UTF-8 sequence or a surrogate pair.
- **TEXT escaping**, in this order: `\` to `\\`, `;` to `\;`, `,` to `\,`, and `\r\n`, `\n`, or `\r` to the two characters `\n`. Other control characters except tab are removed.
- **UID:** `receipt-<id>-<kind>@papertrail.local`. It depends only on the receipt id and the deadline kind, so downloading again updates the same calendar entry instead of duplicating it.
- **All-day event:** `DTSTART;VALUE=DATE:YYYYMMDD` is the deadline. `DTEND;VALUE=DATE:YYYYMMDD` is `addDays(deadline, 1)`, because the end of an all-day event is exclusive. The next-day arithmetic comes from `lib/deadlines`.
- **DTSTAMP** is passed in (the receipt's `created_at`), not read from a clock. Output for the same receipt is byte-identical on every download.
- **VALARM** (when `alarmLeadDays` is not null): `ACTION:DISPLAY`, `TRIGGER:-P<N>D` relative to the event start, and `DESCRIPTION`. The default is 3 days, which is the AC 3.1 reminder. Some calendar clients ignore alarms in imported files, so the summary also states the deadline.
- **Estimated deadlines:** when `isEstimated` is true the description reads "Estimated: standard 30-day policy assumed, not printed on the receipt." An estimate is never presented as a printed term.
- `TRANSP:TRANSPARENT` so the event does not mark the user as busy.

```
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//PaperTrail//Vault 1.0//EN
CALSCALE:GREGORIAN
METHOD:PUBLISH
BEGIN:VEVENT
UID:receipt-1-warranty@papertrail.local
DTSTAMP:20240314T101500Z
DTSTART;VALUE=DATE:20250314
DTEND;VALUE=DATE:20250315
SUMMARY:Warranty expires: Sony WH-1000XM5 (BestBuy)
TRANSP:TRANSPARENT
BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-P3D
DESCRIPTION:Warranty expires in 3 days
END:VALARM
END:VEVENT
END:VCALENDAR
```

### Routes

Both use `runtime = 'nodejs'` and read only from SQLite. In the per-receipt route, `params` is a Promise (`{ params }: { params: Promise<{ id: string }> }`) and the handler runs `const { id } = await params` before validating `id`. `GET` handlers are not cached by default in Next.js 15, and `Cache-Control: no-store` is still sent for the client.

| Route | Behavior |
|---|---|
| `GET /api/receipts/[id]/calendar.ics?kind=return\|warranty\|all&alarm=<0-60>\|none` | Events for one receipt. `kind` defaults to `all`, `alarm` to 3. |
| `GET /api/calendar.ics?kind=...&alarm=...&from=YYYY-MM-DD` | One calendar with every non-null deadline on or after `from` (default: today in UTC). Needs-review receipts with a null deadline are skipped. At most 1000 events. |

- **Headers:** `Content-Type: text/calendar; charset=utf-8`, `Content-Disposition: attachment; filename="papertrail-receipt-<id>.ics"` (bulk: `papertrail-deadlines.ics`; the name is built from integers only), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
- **Errors:** `400 { "error": "invalid_request" }` for an `id` that does not match `^[1-9][0-9]{0,15}$`, an unknown `kind`, or a bad `alarm` or `from`. `404 { "error": "not_found" }` when the receipt does not exist. `404 { "error": "no_deadline" }` when no requested deadline exists, because a calendar with zero events is not valid RFC 5545.

---

## Ask My Drawer

`POST /api/ask` answers plain-English questions from stored rows only (AC 3.2). Code lives in `lib/ask/` (`parseQuestion.ts`, `retrieve.ts`, `answer.ts`, `verify.ts`).

### Contract

```ts
// request, validated with zod .strict()
interface AskRequest { question: string }        // trimmed, 1-500 characters

interface Citation {
  kind: 'receipt' | 'aggregate';
  receipt_id: number | null;        // exact receipts.id; null for kind 'aggregate'
  receipt_ids?: number[];           // aggregate only: the receipts summed
  field: 'total' | 'warranty_expires_on' | 'return_deadline' | 'line_item' | 'price_hike';
  amount_minor: number | null;      // exact stored integer; null only when the receipt has no readable total
  currency: string | null;
  amount_display: string | null;    // formatMoney(), for example "USD 349.99"
  date: string | null;              // deadline or purchase date used in the answer
  merchant: string | null;
  is_estimated: boolean;
}

interface AskResponse {
  status: 'answered' | 'not_found';
  answer: string;
  citations: Citation[];            // empty if and only if status is 'not_found'
  filter: ParsedFilter;             // echoed so the UI can show how the question was read
  phrasing: 'template' | 'llm';
}
```

Status codes: `200` for `answered` and `not_found`, `400 { "error": "invalid_request" }` for a bad body, `500 { "error": "internal_error" }` otherwise. `not_found` is a valid answer, not an error.

### Grounded flow

1. **Parse (deterministic, no LLM):** `parseQuestion(question, today)` returns a `ParsedFilter`. `today` is injected as a `DateOnly` (UTC), so tests control it.
   - `intent`: `warranty_expiry` (warranty, guarantee, expire), `return_deadline` (return, refund), `total_spent` (total, spent, how much), `price_hike` (price increase, went up), else `find`.
   - `dateRange`: "this month", "last month", "this year", "last year", "in March 2024", or two ISO dates, resolved with `lib/deadlines` into inclusive `{ from, to }`.
   - `amount`: "over / under / at least / more than / less than" followed by a money value. Each bound is parsed by `parseMoney` at exponents 0, 2, and 3 and bound as `:min0 :min2 :min3`. The SQL selects one with `CASE r.minor_unit_exponent`.
   - `keywords`: remaining tokens after a fixed stop-word list, lowercased, at most 5, each with its plural stem (`headphones` also tries `headphone`).
2. **Retrieve:** prepared statements only. User text reaches SQLite only as bound parameters. The fragments appended to `WHERE` come from a closed set of constants chosen by the parsed filter. `LIKE` values escape `%`, `_`, and `\` and use `ESCAPE '\'`. Every keyword must match `merchant_key` or some `line_items.description` (AND across keywords). Results are ordered by `purchase_date DESC, id DESC` with `LIMIT 20`. Sums use `SUM(total_minor)` grouped by `currency`, and only rows with `needs_review = 0` and a non-null total count.
3. **Build citations** from the retrieved rows: the exact `receipts.id`, stored `total_minor`, and `formatMoney(total_minor, currency, minor_unit_exponent)`. For `total_spent`, one receipt citation per contributing row and one aggregate citation per currency. The aggregate `amount_minor` is the integer sum of its receipt citations.
4. **Compose the answer** with a deterministic template over the citations only, for example: `Your Sony WH-1000XM5 warranty expires on 2025-03-14 (receipt #1, USD 349.99, bought 2024-03-14).` Estimated deadlines add `This date is estimated (365-day standard warranty assumed).` A `needs_review` receipt is stated as needing review. The answer never contains a number, date, merchant, or receipt id that is absent from the citations.
5. **Optional LLM phrasing** (`ASK_LLM_PROVIDER` set): the model receives the citations as JSON plus the template answer, at temperature 0 with a 3 s timeout, and may only rephrase. It does not see the database and does not do retrieval. Its output goes through step 6. Any failure, timeout, or verification failure uses the template, and `phrasing` is `'template'`.
6. **Verify (every answer, template or LLM), `verifyAnswer(answer, citations)`:**
   - Every money token in the answer equals some `citation.amount_display`.
   - Every `#<id>` receipt reference is a `receipt_id` in the citations.
   - Every other numeric token (a date part or a count) appears in the citations' dates or in the count of citations.
   - The aggregate `amount_minor` equals the integer sum of its receipt citations' `amount_minor` in the same currency.
   - An LLM answer that fails any check is discarded. A template answer that fails returns `500 { "error": "ungrounded_answer" }` and logs a bug. The response is never sent.
7. **Not found:** when retrieval returns no rows, `{ status: 'not_found', answer: "I couldn't find a matching receipt in your vault.", citations: [] }`. No amount, date, or id appears in that text.

Money is formatted by `formatMoney(minor, currency, exponent)` as `<ISO code> <grouped whole>.<fraction>`, for example `USD 1,299.00`, with a leading `-` for negatives. It uses integer and string operations only.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties 1-6 are implemented with fast-check inside Vitest. Criteria 1.1 and 1.3 are not properties: they depend on filesystem timing and UI wiring, and are covered by integration and example tests in the Testing Strategy.

**fast-check configuration** (`test/setup/fc.ts`, loaded through Vitest `setupFiles`):

```ts
import fc from 'fast-check';
const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : (Math.random() * 2 ** 31) | 0;
fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100), seed });   // never below 100
console.info(`[fast-check] seed=${seed}`);   // reproduce a failure: FC_SEED=<seed> FC_PATH=<path> vitest --run
```

Every property test carries a tag comment: `// Feature: papertrail, Property <n>: <title>`. On failure, fast-check prints the shrunk counterexample, seed, and path. CI uses `FC_RUNS=500`.

### Property 1: Currency integer math and balance invariant

*For any* list of line items, tax, and tip that are safe non-negative integers, with `total_minor` computed by integer addition, `sum(items) + tax + tip === total_minor`, and every value in the pipeline satisfies `Number.isSafeInteger`.

- The persisted receipt, read through `v_receipt_balance`, satisfies `|balance_delta_minor| <= 1`, which is the approved AC 2.1 tolerance. Generator-built receipts have `balance_delta_minor` exactly 0 and `computed_delta_minor === stored_delta_minor`.
- *For any* perturbation `e` in `[-5, 5]` added to the total, the receipt is stored unflagged if and only if `|e| <= 1`. Otherwise it has `needs_review = 1`, the reason `balance_mismatch`, and a stored delta of exactly `e`. Nothing is rounded or adjusted.
- *For any* receipt whose total is `null`, the stored row has `balance_delta_minor = 0`, `needs_review = 1`, the reason `total_unreadable`, and `confidence = 0`. The row is excluded from `v_receipt_balance`.
- *For any* currency in `{USD (2), JPY (0), KWD (3)}` and any safe integer `n`, `parseMoney(formatMoney(n, c, exp), exp) === n`. For exponent 3 the round trip is checked for `|n| >= 1_000_000`, because the approved rule makes a lone separator followed by exactly 3 digits ambiguous. `parseMoney('5.123', 3) === null` is an example test.

**Validates: Requirements 2.1**

```ts
const amount = fc.integer({ min: 0, max: 1_000_000_000_000 });   // 100 items stay below 2^53
const receiptArb = fc.record({
  items: fc.array(fc.record({ description: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,30}$/),
                             quantity: fc.integer({ min: 1, max: 99 }), amount_minor: amount }), { minLength: 1, maxLength: 100 }),
  tax: amount, tip: amount,
});
fc.assert(fc.property(receiptArb, ({ items, tax, tip }) => {
  const total = items.reduce((s, i) => s + i.amount_minor, 0) + tax + tip;
  const row = persistAndReadBalance(db, { items, tax, tip, total });           // in-memory SQLite
  return Number.isSafeInteger(total) && row.stored_delta_minor === 0 && row.computed_delta_minor === 0;
}));
```

### Property 2: Leap-year and month-end deadline accuracy

*For any* valid `DateOnly` `p` and any `n` in a bounded range, `addDays`, `addMonths`, and `addYears` equal the result of an independent oracle that steps through a days-in-month table. The result is a valid calendar date. A larger window gives a date at or after a smaller one.

- Oracle (test code only): `DIM = [31,28,31,30,31,30,31,31,30,31,30,31]` with its own leap rule. `addDays` steps one day at a time. `addMonths` adds to the month index and clamps `d` to the target month length.
- Fixed examples: `2024-01-31 + 1 month = 2024-02-29`, `2023-01-31 + 1 month = 2023-02-28`, `2024-02-29 + 12 months = 2025-02-28`, `2024-02-29 + 4 years = 2028-02-29`, `isLeapYear(1900) === false`, `isLeapYear(2000) === true`, `isLeapYear(2100) === false`, `2023-12-31 + 1 day = 2024-01-01`, `2023-12-31 + 1 month = 2024-01-31`.
- Monotonicity: `n <= m` implies `addDays(p, n) <= addDays(p, m)` (ISO strings compare in date order), and the same for months.
- Consistency: `daysBetween(p, addDays(p, n)) === n`, `addDays(p, daysBetween(p, addTerm(p, t))) === addTerm(p, t)`, and `fromDayNumber(toDayNumber(p)) === p`.

**Validates: Requirements 2.2**

```ts
const dateArb = fc.date({ min: new Date('1900-01-01'), max: new Date('2200-12-31') })
  .map(d => d.toISOString().slice(0, 10));                       // generator only; the module never uses Date
fc.assert(fc.property(dateArb, fc.integer({ min: 0, max: 1200 }), (p, n) =>
  addMonths(p, n) === oracleAddMonths(p, n) && parseDateOnly(addMonths(p, n)) !== null));
fc.assert(fc.property(dateArb, fc.nat(800), fc.nat(800), (p, a, b) =>
  addDays(p, Math.min(a, b)) <= addDays(p, Math.max(a, b))));
```

### Property 3: SHA-256 dedup idempotency

*For any* receipt document `D` and any `N` from 2 to 6, ingesting the bytes of `D` `N` times, sequentially or concurrently, leaves exactly one `receipts` row with `file_sha256 = sha256(D)`. The first result is `created` or `needs_review`, and every other result is `duplicate` with the same `receiptId`. The `line_items` and `alerts` counts do not change after the first ingest. Bytes that differ in any one position produce a separate receipt.

**Validates: Requirements 1.2**

```ts
fc.assert(fc.asyncProperty(receiptDocArb, fc.integer({ min: 2, max: 6 }), async (doc, n) => {
  const db = freshDb();
  const results = await Promise.all(Array.from({ length: n }, () => ingestFile({ bytes: doc, filename: 'r.txt', source: 'upload', db })));
  const rows = db.prepare('SELECT COUNT(*) c FROM receipts WHERE file_sha256 = ?').get(sha256(doc));
  return rows.c === 1 && results.filter(r => r.status === 'duplicate').length === n - 1;
}));
```

`receiptDocArb` renders a text receipt from generated merchant, date, items, and total, so documents pass type detection.

### Property 4: `.ics` validity

*For any* events built from generated text, dates, and ids, the output of `buildCalendar` satisfies all of these.

- Every physical line is at most 75 octets, and every physical line decodes as valid UTF-8, so no character is split.
- Line endings are CRLF only. After removing each `\r\n`, no `\r` or `\n` remains.
- `unfold(foldLine(x)) === x` for any single content line `x`, and `unescapeText(escapeText(s)) === s` for any string `s`.
- For every event, `DTEND` equals `DTSTART + 1 day`, including at the Dec 31 and Feb 28/29 boundaries.
- The `UID` is the same for the same receipt id and kind, and different for different pairs.

**Validates: Requirements 3.1**

```ts
const textArb = fc.string({ unit: fc.constantFrom('a', 'Z', '1', ' ', ';', ',', '\\', '\n', '\r\n', 'é', '日', '😀'), maxLength: 400 });
fc.assert(fc.property(fc.array(eventArb(textArb), { minLength: 1, maxLength: 5 }), (events) => {
  const ics = buildCalendar(events);
  const lines = ics.split('\r\n');                                // last element is '' after the final CRLF
  return lines.at(-1) === '' && lines.every(l => Buffer.byteLength(l) <= 75 && !/[\r\n]/.test(l)
    && new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(l)) === l);
}));
```

### Property 5: Price-hike threshold monotonicity and integer exactness

*For any* safe integers `old > 0`, `new >= 0`, and threshold `pct` in `[0, 1000]`:

- `isPriceHike(old, new, pct)` equals the `BigInt` oracle `new > old && (new - old) * 100n >= old * pct`. No rounding occurs.
- It is false whenever `new <= old`.
- It is monotone in the new price: if it is true for `new`, it is true for every larger `new`. It is anti-monotone in the threshold: if true for `pct`, it is true for every smaller `pct`.
- It is scale-invariant: for `k >= 1` with `k * new` safe, the result is unchanged when both prices are multiplied by `k`.
- *For any* series of at least 2 invoices with the same merchant, item, and currency, dated one cadence band apart, whose last total is higher than the one before it, persisting the series stores exactly one `price_hike` alert on the last invoice with `delta_minor = last - previous`. Re-running detection any number of times leaves one alert. A single receipt (no prior) produces none.
- *For any* two receipts of the same series, detection flags the later one only when the gap between them is inside a cadence band (6-8, 27-33, 88-94, or 360-371 days) and the price rose. A gap outside every band produces no flag and no alert, even when the price rose.

**Validates: Requirements 2.3**

```ts
fc.assert(fc.property(fc.integer({ min: 1, max: 1e12 }), fc.integer({ min: 0, max: 2e12 }), fc.integer({ min: 0, max: 1000 }),
  (o, n, pct) => isPriceHike(o, n, pct) === (n > o && BigInt(n - o) * 100n >= BigInt(o) * BigInt(pct))));

// Series arbitrary: 2 to 6 invoices, one shared gap band, totals that end with an increase.
const band = fc.constantFrom([6, 8], [27, 33], [88, 94], [360, 371]);
const seriesArb = fc.tuple(band, fc.integer({ min: 2, max: 6 }), fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }))
  .chain(([[lo, hi], len, base, bump]) =>
    fc.array(fc.integer({ min: lo, max: hi }), { minLength: len - 1, maxLength: len - 1 })
      .map(gaps => ({ gaps, base, last: base + bump })));       // earlier totals equal base; the last total is base + bump

// Single-gap arbitrary: any gap from 1 to 400 days; the oracle is band membership.
const inBand = (g: number) => [[6, 8], [27, 33], [88, 94], [360, 371]].some(([lo, hi]) => g >= lo && g <= hi);
fc.assert(fc.property(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 1, max: 1e9 }), fc.integer({ min: 1, max: 1e9 }),
  (gap, base, bump) => hikeFlagged(twoReceipts(gap, base, base + bump)) === inBand(gap)));
```

### Property 6: Ask My Drawer grounding

*For any* vault contents and any question string, including random text and SQL-like strings:

- Every citation `receipt_id` exists in `receipts`, and its `amount_minor`, `currency`, and `date` equal the stored values. An aggregate's `amount_minor` equals the sum of the cited receipts' amounts for that currency.
- Every money token in `answer` equals some citation's `amount_display`, and every `#<id>` in `answer` is a cited receipt id.
- `citations.length === 0` if and only if `status === 'not_found'`, and a not-found answer contains no digits.
- An LLM phraser stub that adds an invented amount or receipt id is rejected, and the response has `phrasing: 'template'` with a verified answer.
- The `receipts` row count is unchanged after the call.

**Validates: Requirements 3.2**

```ts
fc.assert(fc.asyncProperty(vaultArb, questionArb, async (vault, q) => {
  const db = seedVault(vault);
  const res = await answerQuestion(db, q, '2024-06-15', { phraser: lyingPhraser });
  const ids = new Set(db.prepare('SELECT id FROM receipts').pluck().all());
  return res.citations.every(c => c.kind === 'aggregate' || ids.has(c.receipt_id!))
    && (res.citations.length === 0) === (res.status === 'not_found')
    && moneyTokens(res.answer).every(t => res.citations.some(c => c.amount_display === t));
}));
```

---

## Testing Strategy

Vitest runs every layer. Tests live in `test/unit`, `test/property`, and `test/integration`.

- **Database injection:** tests never use the singleton. They call `freshDb()` (a `:memory:` database with migrations applied and no seed) and pass the handle as `db` to `ingestFile({ ..., db })`, `persistReceipt(db, ...)`, and the recurring and ask functions. Property 3 does the same, so concurrent ingests share one in-memory database. Only the route handlers and the watcher use `getDb()`.
- **Hook and `test` script:** `.kiro/hooks/verify-parser.json` fires on saves of `.ts` and `.tsx` files under `lib/`, `parser/`, `utils/`, and `test/`, with an optional `src/` prefix, and runs `npm test -- --run`. The `test` script in `package.json` must therefore be `vitest`, and `--run` makes Vitest run once instead of watching.

| Layer | Scope | Tools |
|---|---|---|
| Property tests (fast-check) | Pure and near-pure logic: `parseMoney` and `formatMoney`, `lib/deadlines`, `lib/ics`, `isPriceHike`, `parseQuestion`, `verifyAnswer`, plus Properties 1, 3, 5, and 6 against SQLite | Properties 1-6 above, at least 100 runs each |
| Example unit tests | Specific cases and error paths: zod rejection of floats and impossible dates, quarantine of a bad file, `parseMoney('5.123', 3) === null`, ICS header and VALARM text, route status codes (400, 404, 413, 422) | Handlers called directly with `Request` objects |
| Integration tests | The pieces together on real SQLite and the real filesystem (below) | `better-sqlite3` `:memory:`, `fs.mkdtemp` |

- **Integration tests:**
  - Migrations `0001` and `0002` applied to `:memory:`, then the CHECK constraints are exercised directly (a float amount, `2023-02-30`, an unflagged row with delta 2, and a null total with `needs_review = 0` or `confidence > 0` are all rejected).
  - Start the watcher on a temp directory, write a file, and assert the receipt appears within 2000 ms (AC 1.1). Also check that `.failed/` and `.tmp` files are ignored and a restart does not create duplicates.
  - Upload and email routes end to end through `ingestFile()` (AC 1.3).
  - Seeding produces 4 rows covering the 3 steering scenarios (see Seed data note), and the streaming series raises exactly one price-hike alert, on the later invoice (AC 2.3).
  - Price-hike boundaries with one prior: no prior gives no flag, gaps of 5, 6, 8, 9, 26, 27, 33, 34 days give the expected flag, and a hike on the first pair of a series is flagged. Inserting an earlier invoice after a later one makes the later one qualify.
- **Not mocked:** SQLite, the migrations, hashing, the deterministic parsers, the deadline and ICS modules, and the persistence transaction. Tests never replace the database with a stub.
- **Faked at the edges only:** the clock (`today` and `dtstamp` are passed in), the OCR engine (returns fixture text; one opt-in slow test runs real `tesseract.js`), and the vision and LLM providers (stubs, including a stub that lies).
- **Fixtures:** `test/fixtures/receipts/` holds the 4 seed documents (3 sample receipts and the earlier streaming invoice) plus edge documents: unreadable total, imbalance of 2, JPY, KWD, European decimal comma, leap-day purchase, Dec 31 purchase, "standard return policy" wording, and a document with no merchant. Property tests build documents from generators, not from these files.
- **Coverage targets** (enforced by Vitest thresholds): `lib/deadlines`, `lib/ics`, `lib/extraction/money.ts`, and `lib/recurring` at 95% lines and 90% branches. The rest of `lib/` at 85% lines. Route handlers at 80% lines. Coverage is a floor, and the properties above are the correctness evidence.
