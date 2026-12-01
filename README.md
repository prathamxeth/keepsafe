<div align="center">

# KeepSafe

**Your encrypted, local-first document vault**

Receipts • Warranties • IDs • Bills — All in one place, forever.

[![Runtime](https://img.shields.io/badge/Runtime-macOS%20%7C%20Cloudflare%20Workers-blue?style=flat-square)](https://github.com)
[![AI Pipeline](https://img.shields.io/badge/AI-4%E2%80%91Tier%20Gemini%20%2B%20Groq-8b5cf6?style=flat-square)](https://github.com)
[![Security](https://img.shields.io/badge/Security-Encrypted%20Vault%20%2B%20CSP-green?style=flat-square)](https://github.com)
[![Tests](https://img.shields.io/badge/Tests-1%2C364%20Passing-brightgreen?style=flat-square)](https://github.com)

</div>

---

## What KeepSafe Does

| Feature | Description |
|---------|-------------|
| **📄 Structured Extraction** | Merchant, date, line items, tax, tip, total — automatically parsed from receipts, bills, and invoices |
| **🔐 Personal Document Vault** | Passports, IDs, licenses, policies stored with AES-256-GCM encryption |
| **💬 Natural Language Q&A** | "When does my laptop warranty expire?" — Get answers from your documents |
| **📅 Calendar Export** | `.ics` feeds for return windows, warranties, and renewal deadlines |
| **💾 Encrypted Backup** | Export your vault, restore anywhere — passphrase-protected |

### Zero-Invention Policy

Fields that cannot be read are stored as `null` and flagged for review. Prices, taxes, and dates are never guessed. Default deadlines (30-day return, 365-day warranty) apply only when the document states "standard" and are marked **estimated**.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Input["📥 Ingestion"]
        A[Web/PWA Dropzone]
        B[macOS Inbox Folder]
        C[Finder Quick Action]
        D[Email / Share Target]
    end

    subgraph Security["🛡️ Security Layer"]
        E[Token Guard]
        F[Rate Limiter]
        G[Origin Validation]
    end

    subgraph Storage["💾 Dual Storage Engine"]
        H[Node.js / SQLite<br/>+ Local Vault]
        I[Cloudflare Workers<br/>+ D1 / R2]
    end

    subgraph AI["🤖 4-Tier AI Pipeline"]
        J[Extraction & Q&A]
    end

    A --> E
    B --> E
    C --> E
    D --> E
    E --> F --> G --> H
    E --> F --> G --> I
    H --> J
    I --> J
```

---

## 4-Tier AI Failover Pipeline

KeepSafe cascades through AI models for maximum reliability. If one fails, the next takes over — ending in fully offline mode.

```mermaid
flowchart TD
    A[User Query] --> B[gemini-4-hydrogen]
    B -->|success| Z[Return Answer]
    B -->|failure| C[gemini-3.8-flash]
    C -->|success| Z
    C -->|failure| D[groq/openai/gpt-oss-120b]
    D -->|success| Z
    D -->|failure| E[groq/openai/gpt-oss-20b]
    E -->|success| Z
    E -->|failure| F[Offline Vault Mode]
    F --> Z

    style A fill:#e0e7ff
    style Z fill:#d1fae5
    style F fill:#fef3c7
```

---

## Receipt Ingestion & Security Lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant M as Middleware
    participant E as Extraction Engine
    participant V as Vault Storage
    participant C as Calendar / Q&A

    U->>M: Upload Document
    M->>M: Validate Token / Passphrase
    M->>M: Check Rate Limit
    M->>M: Verify Origin
    M->>E: Forward to Extraction
    E->>E: Detect Type (PDF/Image/Text)
    E->>E: OCR / Parse / Extract
    E->>V: Store Encrypted
    V->>V: Compute Deadlines
    V->>C: Generate .ics / Enable Q&A
    C->>U: Return Confirmation
```

---

## Platform Setup Guides

<details open>
<summary><strong>🍎 macOS Desktop Daemon + Watch Folder + Finder Quick Actions</strong></summary>

### Prerequisites

- Node.js v22.x (`node --version`)
- macOS 12+

### Setup Checklist

- [ ] Clone the repository
- [ ] Install dependencies
- [ ] Configure environment variables
- [ ] Build and install daemon

### Commands

```bash
# Clone and install
git clone https://github.com/your-username/papertrail.git
cd papertrail
npm install

# Create the local environment file
touch .env.local
# Add PAPERTRAIL_SHARE_TOKEN and any optional API keys to .env.local

# Build and install
npm run build
./scripts/desktop/install-macos.sh
```

### What Gets Installed

| Component | Location |
|-----------|----------|
| Inbox Folder | `~/Desktop/PaperTrail Inbox` → symlink to `./inbox-drop` |
| LaunchAgent | `~/Library/LaunchAgents/com.papertrail.agent.plist` |
| Quick Action | `~/Library/Services/Send to PaperTrail.workflow` |
| Logs | `~/Library/Logs/papertrail.log` |

### Usage

1. Open `http://127.0.0.1:3000/?token=YOUR_TOKEN`
2. Drop files into `~/Desktop/PaperTrail Inbox`, or
3. Right-click any PDF/image → **Quick Actions** → **Send to PaperTrail**

### Uninstall

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.papertrail.agent.plist
rm ~/Library/LaunchAgents/com.papertrail.agent.plist
rm ~/Library/Services/Send\ to\ PaperTrail.workflow
rm ~/Desktop/PaperTrail\ Inbox
```

</details>

<details>
<summary><strong>☁️ Cloudflare Workers + D1 Global Edge Deployment</strong></summary>

### Prerequisites

- Cloudflare account
- Wrangler CLI installed

### Setup Checklist

- [ ] Install Wrangler and OpenNext packages
- [ ] Authenticate with Cloudflare
- [ ] Create D1 database
- [ ] Apply database migrations
- [ ] Configure secrets
- [ ] Build and deploy

### Commands

```bash
# Install Cloudflare packages
npm install -D wrangler@^4.54.0 @opennextjs/cloudflare@^1.20.19

# Authenticate
npx wrangler login

# Create the configured D1 database
npx wrangler d1 create papertrail
# Copy the database_id into wrangler.jsonc

# Apply migrations
npx wrangler d1 migrations apply papertrail --remote

# Set secrets (never use vars for sensitive values)
npx wrangler secret put PAPERTRAIL_SHARE_TOKEN
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY

# Build and deploy
PAPERTRAIL_RUNTIME=cloudflare npx opennextjs-cloudflare build && npm run cf:deploy
```

### Demo Mode

Set `"PAPERTRAIL_DEMO_MODE": "true"` in `wrangler.jsonc` to seed sample receipts on first request.

### Storage Options

| Storage | Max File Size | When to Use |
|---------|---------------|-------------|
| D1 BLOBs | 2 MB | Default, most receipts |
| R2 Bucket | Unlimited | Large documents, enable `VAULT_BUCKET` binding |

</details>

<details>
<summary><strong>📱 iOS, Android & Desktop PWA</strong></summary>

### Install as App

**Desktop (Chrome, Edge, Safari):**
1. Navigate to your KeepSafe URL
2. Click the install icon in the address bar, or
3. Menu → **Install App**

**iOS (Safari):**
1. Open KeepSafe in Safari
2. Tap the share button
3. Select **Add to Home Screen**

**Android (Chrome):**
1. Open KeepSafe in Chrome
2. Tap menu → **Add to Home Screen** or **Install App**

### Share from Mobile

**Android (after PWA install):**
1. Open any PDF or image
2. Tap **Share**
3. Select **KeepSafe** from the share sheet

**iOS (Apple Shortcut):**
1. Create a new Shortcut
2. Add **Receive** → Files, Images, PDFs from Share Sheet
3. Add **Get Contents of URL**:
   - URL: `https://your-server.com/api/ingest/share-target`
   - Method: POST
   - Body: Form with `files` = Shortcut Input
4. Add header `X-PaperTrail-Token: YOUR_TOKEN`

</details>

---

## Configuration Reference

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PAPERTRAIL_SHARE_TOKEN` | unset | Whole-app access token (16+ chars). **Required for production.** |
| `GEMINI_API_KEY` | unset | Google Gemini API key. Sent via header, never logged. |
| `GROQ_API_KEY` | unset | Groq API key for LLM fallback. |
| `PAPERTRAIL_RUNTIME` | `local` | `local` = SQLite, `cloudflare` = D1/Workers. |
| `PAPERTRAIL_DEMO_MODE` | `false` | Seed sample receipts on first request. |
| `PAPERTRAIL_DB_PATH` | `./data/papertrail.db` | SQLite database path (local only). |
| `PAPERTRAIL_VAULT_DIR` | `./data/vault` | Document storage (local only). |
| `INBOX_DIR` | `./inbox-drop` | Watched folder (local only). |
| `VISION_PROVIDER` | unset | Vision model for image extraction. |
| `ASK_LLM_PROVIDER` | unset | LLM provider for Q&A. |

### Rate Limit Thresholds

| Endpoint | Limit | Window |
|----------|-------|--------|
| `/api/chat` | 30 requests | 1 minute |
| `/api/ask` | 30 requests | 1 minute |
| `/api/documents` | 60 requests | 1 minute |
| `/api/documents/unlock` | 10 requests | 1 minute |
| `/api/ingest/upload` | 20 requests | 1 minute |
| `/api/ingest/email` | 10 requests | 1 minute |
| `/api/ingest/share-target` | 20 requests | 1 minute |
| `/api/vault/backup` | 5 requests | 1 minute |
| `/api/vault/envelope` | 20 requests | 1 minute |

### Security Layers

| Layer | Protection |
|-------|------------|
| **Token Guard** | Timing-safe comparison, 16+ character minimum |
| **Rate Limiting** | Per-endpoint limits, IP-based with proxy awareness |
| **Origin Validation** | `Sec-Fetch-Site` and `Origin` header checks |
| **CSP Headers** | `X-Frame-Options: DENY`, `nosniff`, strict referrer |
| **Encryption** | AES-256-GCM, PBKDF2-SHA256 with 100,000 iterations |

---

## Development & Testing

```bash
# Development server with file watcher
npm run dev

# Type checking
npx tsc --noEmit

# Run test suite
npx vitest run

# Full CI suite with coverage
npm run test:ci

# Production build
npm run build && npm start
```

### Project Structure

```
app/                 Next.js App Router (pages & API)
components/          React UI components
lib/                 Core: db, extraction, security, api
migrations/          Database migrations (SQLite & D1)
scripts/desktop/     Platform installers
test/                Unit, integration, property tests
public/              Static assets, PWA manifest, icons
```

---

<div align="center">

**KeepSafe** — Your documents, encrypted, on your terms.

</div>
