// Logic of GET /llms.txt: a short, stable description of KeepSafe for AI agents and tools that
// read llms.txt (https://llmstxt.org). It names the pages, the API, the receipt shape and the
// same-origin rules, so an agent can use the vault without scraping the UI. It describes the API
// only, never vault data, so the middleware serves it without a token.

export const LLMS_TXT = `# KeepSafe

> A local-first vault for receipts, bills and warranties. It ingests PDF, PNG and JPEG receipts and
> emailed receipts, extracts the merchant, date, line items, tax, tip and total as exact integer
> minor units, computes return and warranty deadlines, detects price hikes on recurring bills, and
> answers plain-English questions from the stored rows only. Everything runs on one machine over
> SQLite. There is no account and no external service.

## Principles

- Zero invention: a field that cannot be read is stored as null and the receipt is flagged
  needs_review. Prices, taxes and dates are never guessed. The default deadlines (30-day return,
  365-day warranty) apply only when the document says "standard" or prints no term, and they are
  marked estimated wherever they appear.
- Integer money: every amount is an integer in minor units (amount_minor), never a float, stored
  with its currency and minor-unit exponent.
- Deterministic: the same bytes always produce the same extraction for a given engine version.
- Private by construction: the Personal Vault (identity and policy documents) is encrypted with a
  passphrase-derived key. No endpoint, this file, the .ics feed or /api/ask ever returns a full ID
  number. They carry a document's type, its expiry date and at most a masked identifier (last four
  characters). The full ID number exists only inside the encrypted document, and only the browser that
  holds the Vault Password can decrypt it.

## Pages

- [Dashboard](/): receipt cards, alerts, upload and "Ask My Drawer".
  \`/?receipt=<id>\` opens one receipt in a side drawer.
- Receipt page, \`/receipts/<id>\`: one receipt in full. An unknown id returns HTTP 404. Ask My
  Drawer citations link here.
- [Web App Manifest](/manifest.webmanifest): an installable app with an OS share target that posts
  to /api/ingest/share-target.

## API

Responses are JSON unless noted, and amounts are integer minor units. The three ingest routes accept
same-origin browser requests, requests with no Origin header (curl, Apple Shortcuts,
server-to-server), and Sec-Fetch-Site: same-origin or none. A cross-site browser POST gets
403 {"error":"cross_origin_forbidden"}. When PAPERTRAIL_SHARE_TOKEN is set, every page and API needs
the token: Authorization: Bearer <token>, X-PaperTrail-Token: <token>, or the session cookie that a
one-time ?token=<token> sets. This file and the manifest stay public.

- POST /api/ask: body {"question": string, 1 to 500 characters}. Returns {status: "answered" |
  "not_found", answer, citations: Citation[], filter, phrasing}. Every amount in the answer is
  cited with an exact receipt id. A not_found answer has no citations. Read-only.
- GET /api/calendar.ics: every upcoming deadline as an RFC 5545 iCalendar download
  (text/calendar). Query: kind=return|warranty|all, alarm=0-60|none (default 3 days before),
  from=YYYY-MM-DD. Returns 404 {"error":"no_deadline"} when nothing is upcoming. One receipt:
  /api/receipts/<id>/calendar.ics with the same query.
- GET /api/calendar.ics also takes scope=all|receipts|documents (default receipts, so existing
  subscriptions are unchanged). documents and all add one all-day event per expiring personal
  document, with VALARM reminders 90, 30 and 7 days before expires_on by default. Events carry the
  document type and masked identifier only. alarm=none removes every reminder.
- POST /api/ask also answers questions about personal documents ("When does my passport expire?")
  from public metadata only: the document type, holder, masked identifier, expiry date and days
  left. No passphrase is sent. The answer never contains an ID number and is never reworded by a
  language model. The response adds documents:
  DocumentCitation[] ({kind: "document", document_id, doc_type, label, expires_on, days_left,
  needs_review}) in place of receipt citations.
- Personal Vault, none cached. No request carries the Vault Password: the browser unwraps the document
  key from the stored key record and decrypts documents itself. GET /api/vault/envelope returns
  {envelope}, the public key record (salt, wrapped key, canary; null before the safe is set up).
  POST /api/vault/envelope stores that record once. GET /api/documents returns {initialized,
  documents}, where each document is {id, doc_type, title, holder_name, holder_profile,
  identifier_masked, issued_on, expires_on, reminder_days, needs_review, mime_type, payload_kind,
  encrypted_metadata, iv}. POST /api/documents (JSON) stores a browser-encrypted document. GET
  /api/documents/<id>/file returns its encrypted bytes. GET /api/vault/backup returns the whole safe
  as a .keepsafe.json file, and POST /api/vault/backup adds what a backup file is missing. Fields
  that cannot be read are null and the document is flagged needs_review. Dates are never estimated.
- GET [/api/vault/version](/api/vault/version): {"version": string}, an opaque marker that changes
  whenever the vault changes. The dashboard polls it to refresh itself. Never cached.
- POST /api/ingest/upload: multipart/form-data with one or more \`files\` (PDF, PNG or JPEG, decided
  by magic bytes, 10 MB each). Returns {results: IngestResult[]}.
- POST /api/ingest/email: body {from, subject, body, bodyFormat: "text" | "html", receivedAt?,
  attachments?: [{filename, contentType, contentBase64}]}. Returns {results: IngestResult[]}.
- POST /api/ingest/share-target: the OS share-sheet target. multipart/form-data with \`files\`, and
  \`title\`, \`text\` and \`url\` for shared text. A browser share gets a 303 to the vault; send
  Accept: application/json or a \`response=json\` field for the JSON result.

## Schema

- PersonalDocument: {id, doc_type: "aadhaar" | "pan" | "passport" | "driving_license" | "insurance" |
  "certificate" | "other", title, holder_name: string | null, identifier_masked: string | null,
  issued_on: "YYYY-MM-DD" | null, expires_on: "YYYY-MM-DD" | null, reminder_days: number[],
  needs_review: boolean, created_at: ISO 8601}.
- Receipt: {id, merchant: string | null, purchase_date: "YYYY-MM-DD" | null, currency: string | null,
  minor_unit_exponent: number | null, total_minor: number | null, needs_review: boolean,
  review_reasons: string[], return_deadline: "YYYY-MM-DD" | null, return_window_is_estimated:
  boolean, warranty_expires_on: "YYYY-MM-DD" | null, warranty_is_estimated: boolean, is_recurring:
  boolean, price_hike_detected: boolean, price_hike_delta_minor: number | null, source: "upload" |
  "email" | "watcher" | "seed", created_at: ISO 8601}.
- IngestResult: {filename, status: "created" | "needs_review" | "duplicate" | "rejected" | "failed",
  sha256: string | null, receiptId: number | null, reasons: string[]}. The SHA-256 of the exact
  bytes is a receipt's identity, so the same bytes are always a duplicate.
- Citation: {kind: "receipt" | "aggregate", receipt_id: number | null, receipt_ids?: number[],
  field: "total" | "warranty_expires_on" | "return_deadline" | "line_item" | "price_hike",
  amount_minor: number | null, currency, amount_display, date, purchase_date, merchant, item,
  is_estimated, needs_review, delta_minor?, delta_display?}.
`;

export function handleLlmsTxt(): Response {
  return new Response(LLMS_TXT, {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
}
