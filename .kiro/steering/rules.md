---
inclusion: always
---
# PaperTrail Architecture & Accuracy Standards

## Core Stack
- **Framework:** Next.js (App Router, TypeScript strict mode) + Tailwind CSS + Lucide icons.
- **Database:** Local SQLite (`better-sqlite3` or Prisma with SQLite) so the app runs offline with zero external DB setup.
- **Automation:** Node.js `chokidar` background watcher monitoring `./inbox-drop` for new PDFs, PNGs, and JPGs.

## Financial & Date Integrity (Zero Hallucination)
- Never invent or estimate prices, tax amounts, or purchase dates. If a field is unreadable on a receipt, return `null` and flag `needs_review: true`.
- Store all currency amounts as integer minor units (`amount_minor: number`, e.g., cents/paise) to avoid floating-point rounding bugs.
- Return windows default to 30 days and warranties default to 365 days ONLY when explicitly stated as standard or unprinted; mark inferred deadlines with `is_estimated: true`.

## UI & Theme
- Cohesive "Paper Graveyard to Living Vault" dark theme with amber/emerald countdown badges for return windows and warranty expirations.
- Pre-seed 3 realistic sample receipts (electronics warranty, recurring streaming bill with price hike, restaurant split bill) so the vault works immediately on launch.
