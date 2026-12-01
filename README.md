# KeepSafe

A local-first, encrypted vault for receipts, bills, warranties, and personal documents. Drop in a document and KeepSafe extracts merchant, date, items, tax, total, computes return/warranty deadlines, detects price hikes on recurring bills, and answers plain-English questions about your archive.

Everything runs on your machine. The database is SQLite, no account or cloud service is needed, and the app works offline.

## Core Capabilities

- **Structured Extraction** — Merchant, date, line items, tax, tip, total pulled from receipts, bills, and invoices. Return windows and warranty deadlines computed automatically.
- **Personal Document Vault** — Store passports, IDs, licenses, insurance policies with AES-256-GCM encryption. Passphrase-protected, never stored on disk.
- **Natural Language Chat** — Ask questions like "When does my laptop warranty expire?" or "What did I spend at Target last month?" Four-tier fallback: deterministic extraction → OCR → vision (optional) → Gemini/Groq LLM.
- **Calendar Export** — `.ics` feeds for return windows, warranty expirations, and document renewals with configurable reminders.
- **Encrypted Backup/Restore** — Export your vault as a passphrase-encrypted file, restore on any device.

### Zero-Invention Policy

Fields that cannot be read are stored as `null` and flagged for review. Prices, taxes, and dates are never guessed. Default deadlines (30-day return, 365-day warranty) apply only when the document states "standard" or prints no term, and are marked **estimated**.

### Integer Money

Every amount is stored as integer minor units (`amount_minor` in cents/paise). No floating-point arithmetic, no rounding bugs.

## Architecture & Security

### Dual Runtime

| Platform | Database | Storage | OCR |
|----------|----------|---------|-----|
| **macOS / Linux / Windows** | SQLite (`better-sqlite3`) | Local filesystem | tesseract.js |
| **Cloudflare Workers** | D1 | D1 BLOBs or R2 | Text/PDF only |

### Security Model

- **Timing-safe token auth** — Constant-time comparison prevents timing attacks on `PAPERTRAIL_SHARE_TOKEN`.
- **Passphrase-encrypted vault** — PBKDF2-SHA256 (100,000 iterations) derives keys, AES-256-GCM encrypts personal documents.
- **Per-endpoint rate limiting** — Configurable limits prevent abuse (60/min documents, 20/min vault operations).
- **Strict CSP & edge headers** — `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- **API key protection** — Gemini key sent via `x-goog-api-key` header, never in URLs or logs.

---

## Platform Guides

### 1. macOS (Local Daemon + Finder Quick Actions)

#### Prerequisites

- Node.js v22.x (check with `node --version`)
- macOS 12+

#### Setup

```bash
# Clone and install
git clone https://github.com/your-username/papertrail.git
cd papertrail
npm install

# Create environment file
cp .env.example .env.local
# Edit .env.local and add your tokens (see Configuration below)

# Build and install as background service
npm run build
./scripts/desktop/install-macos.sh
```

#### What the installer does

- Creates `~/Desktop/PaperTrail Inbox` → symlink to `./inbox-drop`
- Installs LaunchAgent `com.papertrail.agent` to keep the server running
- Adds Finder Quick Action **Send to PaperTrail** (right-click PDFs/images)

#### Usage

Open `http://127.0.0.1:3000/?token=YOUR_TOKEN` in your browser. The session cookie persists for 400 days.

**Add documents:**
- Save files to `~/Desktop/PaperTrail Inbox`
- Right-click → Quick Actions → Send to PaperTrail
- Drag and drop onto the dashboard

Logs: `~/Library/Logs/papertrail.log`

#### Uninstall

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.papertrail.agent.plist
rm ~/Library/LaunchAgents/com.papertrail.agent.plist
rm ~/Library/Services/Send\ to\ PaperTrail.workflow
rm ~/Desktop/PaperTrail\ Inbox
```

---

### 2. Cloudflare Workers + D1 (Global Edge Deployment)

#### Prerequisites

- Cloudflare account
- Wrangler CLI: `npm install -D wrangler@^4.54.0 @opennextjs/cloudflare@^1.20.19`

#### One-time Setup

```bash
# Authenticate
npx wrangler login

# Create D1 database
npx wrangler d1 create papertrail
# Copy the database_id into wrangler.jsonc

# Apply migrations
npx wrangler d1 migrations apply papertrail --remote
```

#### Configure Secrets

```bash
# Set required secrets (never use vars for secrets)
npx wrangler secret put PAPERTRAIL_SHARE_TOKEN
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY
```

#### Deploy

```bash
# Build and deploy
PAPERTRAIL_RUNTIME=cloudflare npx opennextjs-cloudflare build
npm run cf:deploy
```

#### Demo Mode

Set `"PAPERTRAIL_DEMO_MODE": "true"` in `wrangler.jsonc` to seed sample receipts on first request to an empty database.

---

### 3. Web / Mobile PWA (iOS, Android, Desktop)

#### Install as App

1. Open KeepSafe in your browser (HTTPS required for mobile install)
2. Tap the browser menu → **Add to Home Screen** / **Install App**
3. The app launches as a standalone PWA with offline support

#### Share from Mobile

**Android:** Install the PWA from Chrome, then use the system share sheet → **PaperTrail**

**iOS:** Create a Shortcut that posts to `/api/ingest/share-target`:

1. New Shortcut → **Receive** Files/Images/PDFs from Share Sheet
2. **Get Contents of URL**: `https://your-server.com/api/ingest/share-target`
3. Method **POST**, Request Body **Form**, field `files` = Shortcut Input
4. Add header `X-PaperTrail-Token: YOUR_TOKEN`

---

## Configuration Reference

| Variable | Default | Description |
|----------|---------|-------------|
| `PAPERTRAIL_SHARE_TOKEN` | unset | Whole-app access token (16+ characters). Required for production deployments. |
| `GEMINI_API_KEY` | unset | Google Gemini API key for chat enrichment. Sent via header, never logged. |
| `GROQ_API_KEY` | unset | Groq API key for fast LLM fallback. |
| `PAPERTRAIL_RUNTIME` | `local` | `local` for SQLite, `cloudflare` for D1/Workers. |
| `PAPERTRAIL_DEMO_MODE` | `false` | Seed sample receipts on first request (Cloudflare only). |
| `PAPERTRAIL_DB_PATH` | `./data/papertrail.db` | SQLite database path (local only). |
| `PAPERTRAIL_VAULT_DIR` | `./data/vault` | Document storage directory (local only). |
| `INBOX_DIR` | `./inbox-drop` | Watched folder for auto-ingest (local only). |
| `VISION_PROVIDER` | unset | Vision model provider for image extraction fallback. |
| `ASK_LLM_PROVIDER` | unset | LLM provider for natural language answers. |

---

## Development & Testing

```bash
# Development server with watcher
npm run dev

# Type checking
npx tsc --noEmit

# Run tests
npx vitest run

# Full CI suite with coverage
npm run test:ci

# Production build
npm run build && npm start
```

### Project Structure

```
app/                 Next.js App Router pages and API routes
components/          React UI components
lib/                 Core logic: db, extraction, security, api
migrations/          Database migrations (SQLite and D1)
scripts/desktop/     Platform installers
test/                Unit, integration, and property tests
public/              Static assets, PWA manifest, icons
```

---

## License

MIT
