
# PaperTrail

A local-first vault for receipts, bills and warranties. Drop a document into the watched folder
(or drag it onto the page), and PaperTrail hashes it, deduplicates it, extracts the merchant,
date, items, tax, tip and total, computes return and warranty deadlines, detects price hikes on
recurring bills, and answers plain-English questions about all of it.

Everything runs on your machine. The database is SQLite, no account or server is needed, and the
app works offline.

- **Zero-invention rule.** A field that cannot be read is stored as `null` and the receipt is
  flagged **needs review**. Prices, taxes and dates are never guessed or rounded. The defaults
  (30-day return, 365-day warranty) are applied only when the document says "standard" or prints
  no term, and those deadlines are marked **estimated** everywhere they appear.
- **Integer money.** Every amount is an integer in minor units (`amount_minor`), never a float.
- **Deterministic first.** The same bytes always produce the same extraction result. OCR is a
  fallback tier, and a vision model is an optional extra tier, only ever for images and PDFs.

## Quick start

```sh
npm install
npm run dev
```

Open <http://localhost:3000>. On first launch the vault is seeded with 4 sample receipts (an
electronics purchase with a printed warranty, a restaurant split bill, and two streaming
invoices that demonstrate a price hike) so every feature is visible immediately.

## Runtime prerequisite

This repository is standardized on Node `v22.23.5`. Run `node --version` and `npm run verify:node`
before beginning any `better-sqlite3` work. The SQLite task must not begin until the verification
check passes exactly.

Ways to add receipts:

- **Watched folder.** Save a `.pdf`, `.png`, `.jpg` or `.jpeg` to `./inbox-drop/`. The watcher
  picks it up within about 2 seconds, and the dashboard refreshes itself. Files that cannot be
  processed are moved to `inbox-drop/.failed/` with a `.error.json` sidecar explaining why.
  The folder location can be changed with `INBOX_DIR`.
- **Drag and drop.** Drag files onto the dashboard's upload area (or click *choose a file*).
- **Simulate email receipt.** The button posts a canned order email to the ingest API; every
  click is a new order, so a new receipt.

The database lives at `./data/papertrail.db` and stored copies of the originals at
`./data/vault/<sha256>.<ext>`. Both are git-ignored. Dropping the same file again — or the same
bytes under a different name — is a duplicate: the SHA-256 of the exact bytes is the identity of
a receipt.

## The UI

- **Countdown badges** are emerald when more than 14 days remain, amber at 14 days or fewer
  (the deadline day itself counts), and muted once the deadline has passed. The 14-day cutoff
  is a display rule only.
- **Alerts** show price hikes, receipts that need review, and upcoming deadlines, most severe
  first.
- **Ask My Drawer** answers from stored rows only and cites the exact receipt id and amount for
  every number it states. Estimated deadlines and needs-review receipts are called out in the
  answer.
- **Background.** `public/bg-sky.jpg` is the whole window: a browser frame with its address bar,
  over a sky. It is painted once, on `<body>`, with `background-size: cover` and
  `background-position: center top`. The dashboard is not a second window. It scrolls inside the
  blank pane of that picture, below the address bar. `app/globals.css` holds the picture's size and
  the pane's edges in the picture's own pixels (`--bg-w`, `--bg-h`, `--pane-x0`, `--pane-x1`,
  `--pane-y0`, `--pane-y1`), and the pane follows the picture at every viewport size. If you
  replace the picture, measure those six numbers again; `test/unit/ui/paneLayout.test.ts` fails
  when the size no longer matches. `npm start` only serves files that existed when it started, so
  restart it after replacing the file (no rebuild needed).

## Calendar (.ics) export

Active return windows and warranties can be added to your calendar, with a reminder 3 days
before (AC 3.1):

- One receipt: `/api/receipts/<id>/calendar.ics?kind=return|warranty|all&alarm=<0-60>|none`
- Everything upcoming: `/api/calendar.ics?kind=...&alarm=...&from=YYYY-MM-DD`

Estimated deadlines are labelled "Estimated" in the file. A receipt whose deadlines have passed
shows no export links, because an expired reminder is noise.

`/api/calendar.ics` also takes `scope=all|receipts|documents`. The default is `receipts`, so an
existing subscription is unchanged. `documents` and `all` add one all-day event per expiring
personal document with a reminder 90, 30 and 7 days before `expires_on` (or the schedule set on
that document). `alarm=none` removes every reminder. Events carry the document type and masked
identifier only.

## Personal Vault (IDs, licences, policies)

The **Personal Vault** tab stores a passport, Aadhaar, PAN, driving licence, insurance policy or
certificate, and reminds you before it expires.

- **Encrypted at rest.** The full ID number, date of birth, address, notes, the original file name
  and the file itself are encrypted with AES-256-GCM. A random key per document is wrapped by a key
  derived from your passphrase (PBKDF2-SHA256, 100,000 iterations, the most a Cloudflare Worker
  allows). Only the type, a title, the holder name, a masked identifier (last four characters) and
  the dates are stored readable, because the list and the calendar need them. The database refuses
  an identifier column that holds five digits in a row.
- **Your passphrase is never stored.** It lives in the browser tab's memory, the vault locks after
  15 minutes without use, and a reload locks it. **If you forget it, the documents cannot be
  recovered.** There is no reset.
- **Nothing is guessed.** Fields are read only from labeled text. A date that could be day-first or
  month-first is left empty unless the document proves the order (Aadhaar, PAN and driving licences
  are read day-first, as their issuers print them). A PAN must match its format and an Aadhaar
  number must pass its Verhoeff checksum, or the number is dropped. Anything unread is `null` and
  the document is flagged **needs review**; you can enter the expiry yourself.
- **Ask My Drawer** answers "When does my passport expire?" only while the vault is unlocked, with
  the document type, expiry date and days left. It never states an ID number and is never sent to
  a language model. `/llms.txt` and the `.ics` feed also never carry one.
- **Cloudflare:** a Worker cannot run OCR, so only PDFs with a text layer are read there; an image
  is saved and flagged for review. Without an R2 bucket an encrypted file must be under about 2 MB.
  Run `npx wrangler d1 migrations apply papertrail --remote` (adds `0004_personal_docs.sql`) before
  deploying this version.
- **Not included:** deleting a document, changing the passphrase, and rate-limiting wrong guesses
  (the 100,000-iteration key derivation is the only brake).

## Configuration

All settings are environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `PAPERTRAIL_RUNTIME` | `local` | `local` keeps better-sqlite3 + `./data/vault`; `cloudflare` selects D1 + R2 in a Worker (see [Cloudflare deployment](#cloudflare-deployment)) |
| `PAPERTRAIL_DEMO_MODE` | `false` | In Cloudflare mode, seed the four samples on the first request to an empty D1 database |
| `PAPERTRAIL_DB_PATH` | `./data/papertrail.db` | Local-only SQLite file (`:memory:` allowed for tests) |
| `PAPERTRAIL_VAULT_DIR` | `./data/vault` | Local-only stored copies of ingested files |
| `INBOX_DIR` | `./inbox-drop` | Local-only watched folder; Cloudflare Workers do not run `chokidar` |
| `CONFIDENCE_THRESHOLD` | `80` | Extraction confidence below which the OCR tier runs |
| `PRICE_HIKE_THRESHOLD_PCT` | `0` | Minimum percent increase that counts as a price hike (0–1000; an invalid value stops startup) |
| `OCR_LANG_PATH` | unset | Directory holding `eng.traineddata` for offline OCR (see below) |
| `OCR_CACHE_DIR` | `./data/ocr-cache` | Where OCR language data downloaded on first use is cached |
| `VISION_PROVIDER` | unset | Optional vision model tier (see below) |
| `ASK_LLM_PROVIDER` | unset | Optional LLM rewording of Ask answers (see below) |
| `PAPERTRAIL_SHARE_TOKEN` | unset | Optional whole-app access token, 16+ characters (see [Optional whole-app access token](#optional-whole-app-access-token)) |
| `GEMINI_API_KEY` | unset | Optional server-side Gemini key for the chat card (see [Optional: Gemini chat](#optional-gemini-chat)). Read on the server only, never sent to the browser |
| `PAPERTRAIL_URL` | `http://localhost:3000` | Server the `papertrail` CLI talks to |

## OCR and offline use

PDFs with a text layer and text or HTML documents are parsed directly, with no OCR. Images and
PDFs without a text layer go through `tesseract.js` (English) in **local** mode. Tesseract downloads its language
data (about 5 MB) on first use and caches it in `OCR_CACHE_DIR` (default `./data/ocr-cache`). To
run fully offline, download `eng.traineddata` once and point `OCR_LANG_PATH` at the folder
containing it (the compressed `eng.traineddata.gz` works too):

```sh
OCR_LANG_PATH=./tessdata npm run dev
```

If the language data cannot be loaded (no network, or a wrong `OCR_LANG_PATH`), the OCR worker
gives up after 60 seconds. The image is then quarantined with an `ocr_failed` reason, and the
server keeps running. A corrupt image is refused the same way.

The same bytes always produce the same stored result for a given OCR engine version.

### Cloudflare extraction limit

Workers use the workerless, pure-JS extractor. Text, HTML, and PDF text streams (plain or
`FlateDecode`) work without `pdfjs-dist`, a PDF worker, native canvas or `tesseract.js`. Scanned
PDFs and images return `cloud_ocr_unavailable` rather than trying to load a native OCR worker.
Use the local runtime when you need OCR.

The same bytes always produce the same stored result for a given OCR engine version.

## Optional: vision model tier

When `VISION_PROVIDER` names a provider that the host has registered with
`registerVisionProvider()`, images and PDFs that OCR reads poorly are tried once more by the
vision model. Its output is schema-checked, its own confidence is ignored, and the result is
stored flagged **needs review** unless its balance is exactly 0. When the variable is unset,
the tier is skipped entirely and nothing leaves your machine.

## Optional: LLM rewording of answers

Ask My Drawer always answers from stored rows through a deterministic template. When
`ASK_LLM_PROVIDER` is set and a phraser is supplied, the template may be reworded by a language
model — the model sees only the citations and the template, at temperature 0, with a 3-second
timeout, and its wording is verified against the citations. Any failure or unverifiable claim
falls back to the template. Unset, no LLM is used.

## Optional: Gemini chat

The dashboard's **Ask Gemini** card posts to `POST /api/chat`. The vault always answers first, from
stored receipts, the way Ask My Drawer does. With no key, that answer is the reply and nothing
leaves your machine.

When the server has a `GEMINI_API_KEY`, Gemini (`gemini-3.5-flash-lite`) words the reply. Visitors
never enter or see a key. It is read on the server, sent to Google in an `x-goog-api-key` header, and
never put in a page, a response or a log. Gemini's reply is used only if every amount, date and
receipt number in it is one the vault cited. Otherwise, and whenever Gemini is missing, slow, rate
limited (429) or failing (5xx), the vault's own answer is returned, so chat always works. Each answer
says which one wrote it.

- **What Google receives:** the last 10 chat messages and the vault's verified answer to the newest
  question (the merchant, item, amount and date of the receipts it matched). **Personal documents are
  never sent.** A document question is answered by the vault alone, with or without a key.
- **Who can spend the key:** anyone who can reach the server can use it through `/api/chat`. On a
  public deployment set `PAPERTRAIL_SHARE_TOKEN` and set a quota on the key in Google AI Studio.
- **Limits:** a question is at most 500 characters, a request at most 12 messages, and a reply at
  most 400 tokens. Gemini has 10 seconds to answer.

```sh
# Local: add to .env.local, which is git-ignored
GEMINI_API_KEY='your-key'

# Cloudflare: a secret, never a `vars` value
npx wrangler secret put GEMINI_API_KEY
```

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Development server with the inbox watcher |
| `npm run build` / `npm start` | Production build and server |
| `npm test` | Vitest watch mode |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run test:ci` | Full suite once, with coverage thresholds and 500 property runs |
| `npm run audit` | End-to-end HTTP audit of a production build (see [Audits](#audits)) |
| `npm run audit:browser` | Interactive Playwright audit of a production build |

## Tests

`npm run typecheck` is `tsc --noEmit`. `npm run test:ci` is `FC_RUNS=500 vitest --run --coverage`:
the full suite once, with the six fast-check properties (money and balance, calendar math, dedup
idempotency, `.ics` validity, price-hike thresholds, Ask My Drawer grounding) at 500 runs each,
and the coverage thresholds in `vitest.config.ts`.

`@vitest/coverage-v8` is pinned to the same 4.1.12 release as `vitest`, so the coverage
thresholds run in CI. Reproduce a property failure with `FC_SEED=<seed> FC_PATH=<path> npx vitest --run`.

## Audits

Both audits serve the production build in this folder on a free port with a temporary database,
vault, inbox and OCR cache, so they never read or change your vault. Run `npm run build` first,
and not while `npm start` or the LaunchAgent serves this folder: a build replaces `.next` under a
running server.

- `npm run audit` (`scripts/audit/http-audit.mjs`) checks, over HTTP:
  - the dashboard inside the pane of the sky picture, its glass cards, and no second browser window
  - that every referenced asset loads
  - the receipt drawer
  - static accessibility (headings, names, labels, ARIA references)
  - the 404 page
  - simulated email, PDF and PNG upload (OCR) and a corrupt image
  - four Ask My Drawer questions and their citation links
  - the `.ics` exports, `/llms.txt`, the cross-site guard, and an error-free server log
- `npm run audit:browser` (`scripts/audit/browser-audit.mjs`) acts as a user in Chromium. It clicks a
  card, presses Escape, clicks the backdrop and checks that Tab stays in the drawer. It also
  simulates an email, uploads a file, asks questions, follows a citation and downloads the `.ics`.
  It fails on any console error or failed request. It needs Playwright:
  `npm i -D playwright && npx playwright install chromium` (it falls back to an installed Google
  Chrome). Without Playwright it prints how to install it and exits 0, or 1 with `--require`.

Either audit can check another copy with `--project <dir>`.

## For AI agents

`GET /llms.txt` ([llmstxt.org](https://llmstxt.org) format) describes PaperTrail, its pages, its API
and the receipt, result and citation shapes, so an agent can use the vault without reading the UI.
It is served without a token, like the manifest.

## Layout

```
app/                 Next.js 15 App Router pages and API routes
components/          Server and client UI components
lib/                 All logic: db, ingest, extraction, watcher, deadlines, ics, recurring, ask, api
inbox-drop/          Watched folder (.failed/ holds quarantined files)
data/                Git-ignored database and vault copies
test/                Fixtures, helpers, and unit/integration/property suites
```

## Cloudflare deployment

Cloudflare is an optional second runtime. **Local is still the default:** no Cloudflare package,
account or D1 database is needed for `npm run dev`, `npm run build`, `npm start`, the watcher,
SQLite or `./data/vault`.

Cloudflare uses `PAPERTRAIL_RUNTIME=cloudflare` and the D1 `DB` binding. R2 is **optional**: when
no `VAULT_BUCKET` binding is configured, receipt originals are stored as BLOBs in the `vault_blobs`
D1 table (migration 0003). R2 is used automatically if the binding is present.

| Local runtime | Cloudflare runtime |
|---|---|
| `better-sqlite3` at `PAPERTRAIL_DB_PATH` | D1 `DB` binding |
| Atomic copies in `PAPERTRAIL_VAULT_DIR` | `d1://<sha256>.<ext>` BLOBs in D1 `vault_blobs` (or `r2://` if `VAULT_BUCKET` is configured) |
| `chokidar` watches `INBOX_DIR` | Watcher is bypassed; use upload, email or share-target APIs |
| pdfjs/tesseract native and worker dependencies | Pure-JS text/HTML/PDF text-stream extraction; no image OCR |

### One-time setup

The sandbox used to develop this project cannot reach npm, so the Cloudflare packages are declared
in `package.json` but are not installed or represented in `package-lock.json` here. On a machine
with npm access, install the exact supported tooling once. This also updates your lockfile:

```sh
npm install -D @opennextjs/cloudflare@^1.20.19 wrangler@^4.54.0
npx wrangler login
```

Create the D1 database. Copy the `database_id` into the `database_id` field in `wrangler.jsonc`
(or confirm it already matches if you ran this before); `wrangler.jsonc` already has your ID:

```sh
npx wrangler d1 create papertrail
```

`migrations/d1/0001_init.sql`, `0002_recurring.sql` and `0003_vault_blobs.sql` carry the PaperTrail
schema. Apply them **before** the first deploy, and whenever a new migration is added:

```sh
npx wrangler d1 migrations apply papertrail --remote
```

For a public demo, set `"PAPERTRAIL_DEMO_MODE": "true"` in `wrangler.jsonc` (already set). The
first request to an empty D1 database stores the four sample receipts and their originals (as D1
BLOBs when no R2 binding is present). It is idempotent. Set it back to `"false"` before using
the database as a private vault.

For a local Workers preview, copy the example variables and keep secrets out of git:

```sh
cp .dev.vars.example .dev.vars
npm run cf:types
npm run cf:build
npm run cf:preview
```

`cf:types` writes `cloudflare-env.d.ts`, which is git-ignored. In deployed Cloudflare Workers, set
the optional whole-app token, and the optional [Gemini key](#optional-gemini-chat), as secrets
rather than `vars` values:

```sh
npx wrangler secret put PAPERTRAIL_SHARE_TOKEN
npx wrangler secret put GEMINI_API_KEY
npm run cf:deploy
```

The `cf:*` scripts set `PAPERTRAIL_RUNTIME=cloudflare`; local scripts do not. They use
`open-next.config.ts`, `wrangler.jsonc`, `nodejs_compat` and the `ASSETS` binding. Run a Cloudflare
build only after the packages above are installed. Never point a public demo at the same D1 database as private receipts.

### Cloudflare security and operations

- A public demo has no user isolation. Do not put private receipts in it. Set
  `PAPERTRAIL_SHARE_TOKEN` for a non-demo deployment and use HTTPS.
- Original documents are stored as `d1://<sha256>.<ext>` BLOBs in the `vault_blobs` D1 table
  (migration 0003). They are never publicly accessible; `stored_path` is an internal key. D1 BLOBs
  are limited to 2 MB per row; typical text and PDF receipts fit within this. For larger originals,
  add a `VAULT_BUCKET` R2 binding and R2 is used automatically.
- The browser token middleware, `Origin`/`Sec-Fetch-Site` checks, `/llms.txt` and the public PWA
  assets work in either runtime. `/llms.txt` describes API shape only, never stored data.
- D1 is asynchronous. The Cloudflare page/API branches use D1 adapters; the local synchronous
  query path remains unchanged.
- `VAULT_BUCKET` (R2) is optional. Add the R2 binding to `wrangler.jsonc` if you need to store
  originals larger than 2 MB, and run `npx wrangler r2 bucket create <name>` first.

## Share from phones and other devices

Phones and other computers post straight to the PaperTrail server on your network. Nothing goes
through a hosted service. Both paths below end at `POST /api/ingest/share-target`, which accepts
`multipart/form-data` with `files` (PDF, PNG, JPEG, checked by content, not by name) and `title`,
`text` and `url` (shared text becomes a text receipt). A browser share is answered with a `303`
redirect to the vault, which shows a toast for the outcome (`/?receipt=<id>&shared=created`, or
`/?shared=duplicate` and similar). Send `Accept: application/json` or a `response=json` form field to
get the JSON result instead.

For use from other devices, run the production server (`npm run build && npm start`). It listens on
your local network on port 3000.

### Android (installed app share target)

Chrome, Edge and Samsung Internet put an installed web app into the Android share sheet through
the manifest's `share_target`. Two conditions apply:

- **Only installed apps become share targets, and Chrome installs only from a secure origin**:
  HTTPS, or `http://localhost` on the same machine. A plain `http://192.168.x.x:3000` page cannot be
  installed. On a home network either serve PaperTrail over HTTPS with a certificate the phone trusts
  (for example a [mkcert](https://github.com/FiloSottile/mkcert) local CA installed on the phone), or
  open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` on the phone and add
  `http://<computer-ip>:3000`.
- Then open PaperTrail in Chrome, choose **Install app** from the menu, and **PaperTrail** appears in
  the share sheet for PDFs, images and text. If `PAPERTRAIL_SHARE_TOKEN` is configured, first open
  `https://<computer>:3000/?token=<URL-encoded-token>` (or the HTTP URL on a trusted home network)
  in Chrome. PaperTrail sets its HttpOnly session cookie and redirects to the clean URL; install and
  use the share target in that same browser profile.

Use the computer's IP address on Android: `.local` names do not resolve on every Android version.

### iPhone, iPad and Mac (Apple Shortcut)

Safari does not implement web share targets
([MDN compatibility data](https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest/Reference/share_target#browser_compatibility)),
so on Apple devices a Shortcut posts to the same endpoint:

1. New Shortcut, then **Receive** *Files*, *Images*, *PDFs*, *Text* and *URLs* from the **Share Sheet**.
2. **Get Contents of URL**: `http://<computer>.local:3000/api/ingest/share-target`.
3. Method **POST**, Request Body **Form**, with fields `files` (*File*: Shortcut Input) and
   `response` (*Text*: `json`). Add a `text` field instead of `files` for shared text.
4. If the optional access token is set (below), add the header `X-PaperTrail-Token`.
5. Optionally show the result with **Show Notification**.

Test the same request from any terminal:

```sh
curl -F "files=@receipt.pdf" -F response=json -H "X-PaperTrail-Token: $PAPERTRAIL_SHARE_TOKEN" \
  http://<computer>.local:3000/api/ingest/share-target
```

### Optional whole-app access token

To require a credential for the vault, add a token of at least 16 characters to the git-ignored
`.env.local` file (or set it in the process environment):

```sh
PAPERTRAIL_SHARE_TOKEN='use-a-random-secret-of-16-or-more-characters'
```

When it is unset or blank, PaperTrail has no application authentication. When it is set, every
non-public dashboard page, receipt page and `/api/*` endpoint, including both calendar exports,
requires one of these credentials:

- `Authorization: Bearer <token>`
- `X-PaperTrail-Token: <token>`
- `?token=<URL-encoded-token>`
- A valid `papertrail_session` cookie created by a previous valid query token

For a page `GET` or `HEAD`, a valid `?token=` stores an `HttpOnly; SameSite=Lax; Path=/` session
cookie (maximum age: 400 days) and responds with a clean relative redirect that removes the token
from the address bar. The cookie stores a SHA-256-derived session value, not the raw token. On
`/api/*` or a non-GET request, the valid query token is accepted and sets the same cookie without a
redirect, which keeps calendar subscriptions and integrations usable. Cookies are marked `Secure`
when PaperTrail is reached over HTTPS (or a TLS proxy reports HTTPS).

There is **no** loopback, `Host: localhost`, or `X-Forwarded-For` exception. A configured token is
required whether the client reaches `localhost`, an IP address, a `.local` name or another hostname.
The framework files plus the manifest, icons, background image, favicon, `robots.txt` and
`/llms.txt` remain public so an authenticated browser can load and install the PWA and an agent can
discover the API. None of them contain vault data.

Every `POST /api/ingest/upload`, `POST /api/ingest/email` and
`POST /api/ingest/share-target` also checks browser request metadata before it parses the body.
`Sec-Fetch-Site: same-origin` and `none`, plus requests with no `Origin` header, are accepted for
normal browser use, Android sharing, curl, Apple Shortcuts and server-to-server automation.
`Sec-Fetch-Site: cross-site` or `same-site`, an `Origin: null`, a malformed origin, or an origin
whose host differs from the request `Host` receives
`403 { "error": "cross_origin_forbidden" }` with `Cache-Control: no-store`.

#### Limits and deployment guidance

- With no access token, PaperTrail intentionally accepts originless automation requests. It also
  has no DNS-rebinding hostname allowlist, so run the unauthenticated app only on a trusted network
  or bind it to loopback. A future `PAPERTRAIL_ALLOWED_HOSTS` policy could allow only IP literals,
  `localhost` and selected `.local` names.
- A token, a bearer-equivalent session cookie and the first `?token=` URL can be read by anyone who
  can observe plain HTTP. Use HTTPS before exposing PaperTrail beyond a trusted home network, and
  URL-encode query tokens.
- Android browser handling of the `SameSite=Lax` cookie on an OS share-target `POST` has not been
  verified on a physical device. Open the one-time `?token=` URL in the same browser profile and
  test a real share before relying on it.

## Desktop utilities

### Command line

`npm install` links the `papertrail` command (`bin/papertrail-cli.mjs`, no dependencies beyond the
project's own). It talks to the running server, `http://localhost:3000` by default (`--url` or
`PAPERTRAIL_URL` to change it), and sends `PAPERTRAIL_SHARE_TOKEN` as `X-PaperTrail-Token` when it
is set. The process environment takes priority; otherwise the CLI reads the repository's
`.env.local`, then `.env`, for that one value.

```sh
papertrail ingest ~/Downloads/receipt.pdf ~/Downloads/bill.png   # one request, any number of files
papertrail ask "When does my headphones warranty expire?"
papertrail export-ics --output ~/Desktop/papertrail-deadlines.ics  # also --kind, --from, --alarm
papertrail status                                                  # falls back to the SQLite file
```

`papertrail status` reads the database directly (`PAPERTRAIL_DB_PATH`, default
`./data/papertrail.db`) only when the server cannot be reached. A server response such as `401
unauthorized` remains an error rather than falling back to a potentially stale database. The other
commands need the server, so deduplication, OCR, review flags, deadlines and alerts work exactly as
for a drag-and-drop upload.

The installers below record the absolute paths of `node` and `npm`, because launchd, systemd and
file managers start programs with a minimal `PATH` (nvm and Homebrew paths are not on it). Run them
from a shell where `node` works, and run them again after moving the repository or changing Node.

### macOS

```sh
npm run build
sh scripts/desktop/install-macos.sh
```

- `~/Desktop/PaperTrail Inbox` becomes a link to `./inbox-drop`: anything saved there is ingested.
  An existing folder of that name is never replaced.
- LaunchAgent `com.papertrail.agent` (`~/Library/LaunchAgents/com.papertrail.agent.plist`) keeps
  `npm start` running, so the inbox watcher is always on. Logs go to
  `~/Library/Logs/papertrail.log`.
- Finder Quick Action **Send to PaperTrail**: right-click PDFs or images, then **Quick Actions**.
  A notification confirms the upload; a failure shows an alert.

If the repository lives in Desktop, Documents or Downloads, macOS privacy controls block the
background server from reading it; keep the repository elsewhere (for example `~/papertrail`). To
remove: `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.papertrail.agent.plist`, then
delete that file, `~/Library/Services/Send to PaperTrail.workflow` and the Desktop link.

### Linux

```sh
npm run build
sh scripts/desktop/install-linux.sh
```

- systemd user service `papertrail.service` (`systemctl --user status papertrail`) keeps the server
  running and restarts it on failure.
- `~/.local/share/applications/papertrail-ingest.desktop` adds **Open With > PaperTrail Vault** for
  `application/pdf`, `image/png` and `image/jpeg` in GNOME Files, Dolphin and other freedesktop file
  managers. It opens a terminal with the result, which stays open if the upload fails.

To remove: `systemctl --user disable --now papertrail.service`, then delete the unit file and the
desktop entry.

### Windows

```powershell
npm run build
powershell -ExecutionPolicy Bypass -File scripts\desktop\install-windows.ps1
```

This adds a **PaperTrail Vault** shortcut to the Send To menu (`shell:sendto`). Right-click PDFs or
images, then **Send to > PaperTrail Vault** while PaperTrail is running (`npm start`). The console
window stays open if the upload fails. To remove it, delete the shortcut from `shell:sendto`.
