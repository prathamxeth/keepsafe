# Requirements Document

## Introduction

PaperTrail is an automated, zero-effort personal receipt, bill, and warranty vault. The System captures documents from a watched folder or a simulated email drop, extracts structured financial and deadline data, and answers plain-English questions.

## Glossary

- **System**: The PaperTrail application as a whole, including the Watcher, the Ingestion_Service, the Extraction_Pipeline, the Deadline_Calculator, the Price_Hike_Detector, the Calendar_Exporter, the Ask_My_Drawer search, and the Web_UI.
- **Vault**: The SQLite-backed store of receipts, line items, and alerts. Each stored receipt is one vault entry.
- **Inbox_Drop**: The watched folder `./inbox-drop`, into which the user places receipt and bill files.
- **Watcher**: The background service that monitors the Inbox_Drop for added files and triggers extraction.
- **Ingestion_Service**: The shared ingestion function that every entry point (Watcher, drag-and-drop upload, simulated email) calls to hash, deduplicate, extract, validate, and store a document.
- **Extraction_Pipeline**: The deterministic, validated process that turns a document into structured receipt data (merchant, purchase date, line items, tax, tip, total, return window, warranty).
- **Deadline_Calculator**: The pure date-arithmetic module that computes return deadlines and warranty expiration dates from a purchase date.
- **Price_Hike_Detector**: The component that compares a receipt with the previous receipt of the same recurring merchant and flags an increased total.
- **Calendar_Exporter**: The component that generates `.ics` calendar files for return and warranty deadlines.
- **Ask_My_Drawer**: The plain-English search bar and its answering logic, which answers questions from stored receipt rows only.
- **Web_UI**: The browser interface of the System, including the vault dashboard, the drag-and-drop upload area, and the "Simulate Email Receipt" button.
- **Drawer**: The user's collection of stored receipts, bills, and warranties in the Vault. The Ask_My_Drawer search queries the Drawer.
- **SHA-256 hash**: The SHA-256 digest of a file's exact bytes, stored in `file_sha256` and used to detect duplicate files.
- **Minor units**: The smallest unit of a currency (for example cents for USD), so that an amount is stored as an integer scaled by 10 to the power of the currency exponent. Floating-point amounts are not stored.
- **amount_minor**: The integer line-item amount in minor units. A negative value represents a discount.
- **total_minor**: The integer total paid for a receipt, in minor units.
- **balance_delta_minor**: The stored difference `total_minor - (sum of line-item amount_minor + tax + tip)`, in minor units. A value of 0 means an exact balance.
- **needs_review**: A receipt flag set to 1 when a core field cannot be read, the balance is outside the allowed tolerance, or confidence is low. A flagged receipt is stored with its values unchanged and is shown in a review state.
- **is_estimated**: A deadline flag that is true when the return window or warranty term is a default (30 days for returns, 365 days for warranty) because the document says "standard" or does not state the term.
- **purchase_date**: The calendar date of purchase extracted from a receipt, from which return deadlines and warranty expirations are calculated.
- **Return deadline**: The last calendar day on which a return is allowed, calculated from `purchase_date`.
- **Warranty expiration**: The last calendar day on which a warranty is valid, calculated from `purchase_date`.
- **Recurring merchant**: A merchant whose receipts form a recurring series, meaning that an earlier receipt from the same merchant exists and the new receipt follows it at a regular billing interval.
- **Recurring bill**: A bill issued by a Recurring merchant, such as a subscription invoice.
- **Price hike**: An increase of `total_minor` on a bill from a Recurring merchant compared with the previous recurring bill. The receipt is flagged with `price_hike_detected: true` and the exact delta.
- **price_hike_detected**: The receipt flag that is true when a Price hike has been detected.
- **.ics file**: An iCalendar file that a calendar application can import to create reminders.

## Requirements

### Requirement 1: Hands-Free Document Ingestion

**User Story:** As a busy user, I want receipts and bills dropped into my watched folder (or simulated via email) to be automatically parsed and filed without manual typing.

#### Acceptance Criteria

1. WHEN a `.pdf`, `.png`, `.jpg`, or `.jpeg` file is added to `./inbox-drop`, THE Watcher SHALL detect the file within 2 seconds and trigger extraction
2. WHEN a file whose SHA-256 hash matches an existing Vault entry is received, THE Ingestion_Service SHALL skip the file automatically without creating a duplicate Vault entry
3. THE Web_UI SHALL provide a "Simulate Email Receipt" button and a drag-and-drop upload so that users can trigger ingestion for instant testing

### Requirement 2: Deterministic Receipt & Deadline Extraction

**User Story:** As a consumer, I want the app to extract store name, line items, total paid, return deadline, warranty expiration, and subscription price hikes accurately.

#### Acceptance Criteria

1. THE Extraction_Pipeline SHALL store extracted monetary values in integer minor units (`amount_minor`), with the sum of line items plus tax/tip equal to `total_minor` within ±1 minor unit
2. THE Deadline_Calculator SHALL calculate return deadlines and warranty expirations as exact calendar dates from `purchase_date`, handling month-end and leap-year boundaries accurately
3. WHEN a merchant matches a previous Recurring bill and `total_minor` increased, THE Price_Hike_Detector SHALL flag `price_hike_detected: true` with the exact delta

### Requirement 3: Proactive Calendar Export & "Ask My Drawer" Search

**User Story:** As a user, I want one-click `.ics` calendar reminders for expiring warranties/returns and a plain-English search bar to find any receipt.

#### Acceptance Criteria

1. WHILE an item has an active return window or warranty, THE Calendar_Exporter SHALL provide a downloadable `.ics` calendar alert set 3 days prior to expiration
2. WHEN a plain-English query is submitted (e.g., "When does my headphones warranty expire?" or "Total spent this month"), THE Ask_My_Drawer SHALL return grounded answers referencing exact stored receipt IDs and amounts
