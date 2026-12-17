# PocketLedger: Personal Finance & Automated Expense Tracker

> **Status:** Specification v0.2 (pre-development, owner decisions incorporated)
> **Audience:** Developers and AI coding agents implementing the system end to end.
> **Tags used in this document**
> - `[Owner Decision]`: explicitly chosen by the product owner. Binding.
> - `[Proposed Default]`: recommended where the owner said "use default" or was silent. Binding until changed.
> - `[TBD-Template]`: needs a real sample (email or statement) that has not been supplied yet. Implement the framework now, add the template later.
> - MUST / SHOULD / MAY are used as in RFC 2119.

---

## 1. Project Overview

### 1.1 Problem
The owner is a student or early-career earner in India with **one Canara Bank account**, several UPI apps, and some cash spending. Income is small and irregular (stipend, cashbacks, money from friends and family). Manual entry is not sustainable, so the system captures transactions from **bank alert emails** automatically, and manual effort is needed only for cash and exceptions.

### 1.2 Goals
1. **Zero-effort capture:** Canara alert emails become categorized transactions within about a minute.
2. **Trustworthy numbers:** a monthly **PDF statement audit** proves the ledger matches the bank, with a human-in-the-loop conflict screen.
3. **Low-friction categorization:** rules handle recurring payees and amounts. The user handles only the rest.
4. **Complete picture:** cash, ATM withdrawals, reimbursements (Mom), friend repayments and SIP are first-class concepts.
5. **Polished UI on laptop and phone** (installable PWA), with **no push notifications and no email digests**. Anything needing attention appears on the dashboard.

### 1.3 Non-Goals (v1)
- Multi-user or household access. `[Proposed Default]` Single user. Tables carry `user_id` so multi-user stays possible.
- Multiple banks. `[Proposed Default]` One bank account plus a Cash Wallet. The schema supports more accounts.
- UPI Lite and wallet accounts (Paytm, Amazon Pay). `[Owner Decision]` Out of v1.
- Reading SMS, scraping bank sites, Account Aggregator APIs.
- Investment portfolio tracking (NAV, returns). SIPs are tracked only as outflows.
- Stipend tracking or late-stipend alerts. `[Owner Decision]` Stipend is just an income credit.
- Push notifications and email digests. `[Owner Decision]`
- Lending and borrowing (IOUs) beyond reimbursements.
- Native mobile apps. Foreign currency. Scanned (image-only) PDFs.

### 1.4 Principles
- **Statement is the source of truth for money, but the user decides every disagreement** `[Owner Decision]`. Nothing in the ledger is changed by a statement without the user's explicit action (the only exception is the non-conflicting enrichment of empty fields, see 6.5).
- **Never silently drop or silently merge data.** Uncertain items go to the "Needs attention" queue.
- **Idempotent everywhere.** Reprocessing an email, webhook or statement MUST NOT create duplicates.
- **Privacy by default.** The app never gets access to the owner's inbox. It stores minimal data, and sensitive blobs are encrypted.

### 1.5 Glossary
| Term | Meaning |
|---|---|
| Ledger transaction | A row in `transactions`, from any source |
| Statement line | One row parsed from an uploaded bank statement PDF |
| Counterparty | The payee or payer (name, and a UPI ID where available) |
| Transfer | Money moving between the owner's own accounts (Bank → Cash). Not income or expense |
| Claim | Money someone (for example Mom) owes the owner for reimbursable spends |
| UPI Ref | 12-digit UPI reference number, the best deduplication and matching key |
| Tracking start date | The date the owner chooses from which the system tracks. Earlier data is ignored |

---

## 2. Owner Decisions (Summary)

| Topic | Decision |
|---|---|
| Bank | **Canara Bank**, alert emails for all amounts (to verify, see 12.3 step 8) `[Owner Decision]` |
| Alert sender | Always `canarabank@canarabank.com` `[Owner Decision]` |
| Email intake | **Forwarding only.** The app never accesses the owner's Gmail `[Owner Decision]` |
| Inbound route | **No domain, free only** (17 Dec 2026): the dedicated alerts-only Gmail fallback is the primary route, relayed by a Google Apps Script in that mailbox (see 4.1 step 4) `[Owner Decision]` |
| Statement format | **PDF only** (likely password-protected) `[Owner Decision]` |
| Hosting | Free cloud (Vercel + Neon Postgres) with app-level encryption `[Owner Decision]` |
| History | Start from an owner-chosen **tracking start date**. No backfill `[Owner Decision]` |
| ATM withdrawal | Moves money to **Cash Wallet** as a transfer, not an expense `[Owner Decision]` |
| Cash logging | **All three modes** supported: log each spend, log only big ones, weekly count `[Owner Decision]` |
| Mom reimbursements | Irregular lump sums, running "owes" list, partial settlement, copyable summary `[Owner Decision]` |
| Friend repayments | **Reduce the expense** they belong to, not income `[Owner Decision]` |
| Unmatched credits | **Always count as income** (category *Family & Friends*) `[Owner Decision]` |
| SIP | Method not decided: support both UPI payment and bank auto-debit `[Owner Decision]` |
| Budgets | Shown live in the app. **No alerts or notifications** `[Owner Decision]` |
| Auth | Google sign-in **plus app PIN** `[Owner Decision]` |
| Offline | Cash entry works offline and syncs later `[Owner Decision]` |
| Statement vs ledger mismatches | **Ask the owner every time** `[Owner Decision]` |
| Statement-only lines | **Ask the owner every time** `[Owner Decision]` |
| Match tolerance | Exact amount, date within **±1 day** `[Owner Decision]` |
| Month locking | **None.** Show an "Audited" badge, and "Edited after audit" if changed `[Owner Decision]` |
| Month definition | Calendar month `[Owner Decision]` |
| Wallets | None in v1 `[Owner Decision]` |
| Raw email storage | Cleaned, encrypted copy, with retention setting `[Owner Decision]` |
| Backup | Manual export plus a monthly "Backup due" card with one-click laptop download `[Owner Decision]` |
| Categories | Default set below `[Owner Decision]` |
| Build order | Email logging → cash → dashboard → claims → statement audit `[Owner Decision]` |
| Dashboard | Month summary, category charts, daily trend, cash and Mom balance, Needs attention, budget bars `[Owner Decision]` |
| UI extras | Calendar view, swipe actions, recurring list, tap-through charts `[Owner Decision]` |
| Theme | Light and dark following the device, with manual toggle `[Owner Decision]` |
| New payee | Logged as *Uncategorized*, shown in Needs attention, rule suggestion after 2 identical categorizations `[Owner Decision]` |
| Rule conflicts | Most specific wins, then priority order `[Owner Decision]` |
| Everything not listed | `[Proposed Default]` (single user, English UI, INR, one bank account) |

---

## 3. System Architecture & Tech Stack

### 3.1 Architecture

```
 Canara alert ──► Owner's Gmail ──(Gmail filter: auto-forward)──► Secret inbound address
                                                                        │
                                          (Email Worker / inbound-mail service, HMAC-signed)
                                                                        ▼
                                                        POST /api/ingest/email
                                                                        │
                       Sender check ► Template parse ► Dedup ► Normalize ► Rules ► Persist
                                          │ (fail)                                   │
                                          ▼                                          ▼
                                  Needs-attention queue                  Postgres (Neon)

   Monthly PDF ► Statement parser ► Reconciliation engine ► Conflict screen (user decides)
```

### 3.2 Stack `[Proposed Default]`
| Layer | Choice |
|---|---|
| Framework | **Next.js (App Router) + TypeScript** |
| UI | **Tailwind CSS + shadcn/ui**, **Recharts**, TanStack Query, Zod (shared validation) |
| Database | **PostgreSQL on Neon (free)**, Drizzle ORM and SQL migrations |
| Auth | **Auth.js, Google OIDC**, allow-list of the owner's email. Plus a client-side **PIN lock** (see 10) |
| Inbound email | **Cloudflare Email Routing + Email Worker** posting to the webhook (needs an owned domain). Fallback: dedicated alerts-only mailbox (see 4.1) |
| Background work | Almost none. Recurring status is computed at read time. One weekly retention-purge job (Vercel Cron) |
| PDF parsing | `pdfjs-dist` (Node, password supported). Parsing happens in memory |
| PWA | Web App Manifest + Service Worker (Workbox), IndexedDB queue for offline cash entry |
| Hosting | **Vercel (app) + Neon (database)**, free tiers |
| Testing | Vitest, Playwright, fixture-based parser tests |

All inbound and statement handling MUST sit behind interfaces (`EmailSource`, `StatementParser`) so providers can be swapped.

### 3.3 Free-tier Constraints (checked Dec 2026, re-verify at deploy)
- Neon Free: **1 GB storage per project, 100 CU-hours per project per month, scale-to-zero after 5 minutes idle**. When the storage cap is reached, writes that grow the database fail while reads still work.
- Because ingestion is webhook-driven, the app MUST NOT run frequent polling jobs, so the database can idle.
- **Storage estimate:** about 2–3 KB per transaction including indexes and the cleaned email text, roughly 100 MB a year at 100 transactions a day.
- The dashboard shows a **storage meter** and flags it as an attention item at 80 %.

### 3.4 Time, Money, Locale
- Money is stored as **integer paise** (`BIGINT`). Floats MUST NOT be used. Currency is INR.
- Timestamps are `timestamptz` (UTC), displayed in **Asia/Kolkata**. Statement and body dates are plain `date`.
- Display `₹1,23,456.78` (Indian grouping) and `DD MMM YYYY`. Months are **calendar months in IST**.

---

## 4. Email Ingestion & Parsing

### 4.1 Intake: Forwarding Only `[Owner Decision]`
1. The owner creates a **Gmail filter**: `from:canarabank@canarabank.com` → *Forward to* the app's inbound address. Gmail requires the forwarding address to be verified first.
2. **Inbound address:** a long random local part (at least 32 characters, for example `a7f3…@alerts.<owner-domain>`), generated on first run and shown in Settings.
3. **Primary route** `[Proposed Default]`: Cloudflare Email Routing delivers the message to an **Email Worker**, which POSTs `{raw MIME, envelope, received_at}` to `/api/ingest/email` with an **HMAC signature** header. **This needs a domain the owner owns** (a small yearly cost) whose **DNS is managed by Cloudflare** (Email Routing only works on Cloudflare nameservers). Raise this at setup time. *Not used for now: the owner chose the free mailbox route.*
4. **Fallback route** if no domain is available (**chosen by the owner**): a **dedicated Gmail account used only for bank alerts** (nothing else ever goes there). A Google Apps Script running inside that mailbox posts each new alert's raw MIME to `/api/ingest/email` with the same HMAC signature as the Worker route, so the app itself holds no Gmail credentials. This keeps the owner's personal inbox private. Implemented behind `EmailSource` (`integrations/apps-script/Code.gs`).
5. **Gmail verification mail:** the webhook MUST detect Google's forwarding-confirmation email (sender `forwarding-noreply@google.com`), extract the confirmation code and link, and show them in Settings → Ingestion so the owner can complete setup. This message is not stored.
6. **Forwarding health:** the app cannot see forwarding failures directly. If no alert is received for N days (default 3), show an attention item. The monthly statement audit is the backstop.
7. **No backfill:** emails from before forwarding started are never read. Missed days are filled from the statement audit.

### 4.2 Webhook Security
- Verify the HMAC signature (shared secret), a timestamp window (5 minutes) and replay protection (message-id uniqueness).
- **Sender check:** the original `From` header MUST be `canarabank@canarabank.com`. Anything else is **dropped without storing the body**.
- **Authentication results:** record whether the original message carries a passing DKIM or `Authentication-Results` for `canarabank.com`, as `sender_verified` true or false. `[Proposed Default]` unverified messages are still parsed but flagged `unverified_sender` and shown in Needs attention for confirmation (setting `require_verified_sender`, default off to avoid false rejections). The statement audit catches forged entries.
- Discard OTP, promotional and non-transaction messages (no matching template) into the failure queue **only if they came from the allow-listed sender**, otherwise drop silently.

### 4.3 Parsing Pipeline
1. Prefer the `text/plain` part. If only HTML exists, convert to text. Remove link wrappers (`[text](url)` artifacts).
2. Normalize whitespace (collapse runs, including double spaces, to one space).
3. Select a template by **subject and body pattern** (not sender alone, because one sender uses several formats).
4. Extract fields, validate, dedupe, normalize, apply rules, persist, and store a **cleaned copy** (see 4.6).
5. No template matched, or validation failed → **Needs attention** with the cleaned text visible. Never dropped.

### 4.4 Canara Templates `[Owner Decision]` (samples supplied)

All templates live in the `parser_templates` table (editable in Settings with a **test console**: paste an email and see extracted fields). The regexes below are the reference implementation.

**T1: UPI / IMPS / Mobile-banking alert**
- Subject: `UPI/IMPS/MB Transaction Alert`
- Pattern (after normalization, case-insensitive):
  `An amount of INR (?<amount>[\d,]+\.\d{2}) has been (?<dir>DEBITED|CREDITED) on (?<date>\d{2}/\d{2}/\d{2}) (?:from|to) your account (?<acct>XXX\d{3}) (?:to|from) (?<party>.+?) with UPI Ref No\.?:? ?(?<ref>\d{12})\.? Total Available Balance INR \[?(?<bal>[\d,]+\.\d{2})`
- Notes:
  - `DEBITED`: "from your account … **to** PAYEE". `CREDITED`: "to your account … **from** PAYEE". The party is whatever follows `to` or `from` after the account.
  - Date format is **DD/MM/YY**. `28/11/26` means 28 Nov 2026.
  - The balance may be glued to the next sentence (`753.30.To report`, `238.42.If you`). The balance regex MUST stop at the two decimals.
  - The account is masked to three digits (`XXX516`).
  - Payee names are uppercase, may contain initials, and carry **no UPI ID**.

**T2: Card / ATM / POS alert**
- Subject: `ATM/IMPS/UPI Transaction Alert`
- Pattern:
  `A/C (?<acct>XXX\d{3}) linked to card\s*(?<dir>debited|credited) Rs INR (?<amount>[\d,]+\.\d{2}) on (?<date>\d{2}/\d{2}/\d{2}) (?<channel>[A-Za-z ]+?) txn\.? ?Avl Bal is Rs INR \[?(?<bal>[\d,]+\.\d{2})`
- Notes: the sample channel is `POS`. **No merchant name and no reference number.** A value containing `ATM` MUST trigger the ATM-withdrawal flow (see 5.5). The ATM wording is **unconfirmed** `[TBD-Template]`.

**Not yet supplied `[TBD-Template]`:** ATM withdrawal sample, failed or reversed UPI, auto-debit and mandates, bank charges, IMPS/NEFT variants without a `UPI Ref No`. Until then these land in Needs attention, and the statement audit covers them.

### 4.5 Parsed Output & Normalization
`ParsedTransaction`: `direction, amount_minor, txn_date, occurred_at, channel, counterparty_raw?, upi_ref?, account_last3, balance_after_minor?, template_id, source_message_id`.

- **`occurred_at`:** the body has a date but no time. If the email's original `Date` header (IST) falls on the same date as the body date, use that timestamp. Otherwise use the body date at 00:00 IST and set `time_estimated=true`.
- **Counterparty normalization:** uppercase, collapse spaces, strip punctuation, then store `counterparty_raw` and a normalized key. Names may be truncated by the bank, so matching uses fuzzy comparison.
- **Account routing:** last 3 digits are matched to the configured account. A mismatch → Needs attention.

### 4.6 Raw Copy, Retention, Start Date
- **Cleaned copy** `[Owner Decision]`: store only the transaction-relevant paragraph, with account digits hidden, no links, no fraud-blocking boilerplate, no OTP. Encrypt at rest. Retention setting, default **12 months**, a weekly purge job deletes older copies. Parsed transactions are kept.
- **Re-parse** from stored copies after fixing a template. Idempotent. It updates only fields the user hasn't edited.
- **Tracking start date** `[Owner Decision]`: a setting. Emails whose body date is earlier are recorded as `ignored_before_start` (no transaction). The first alert after the start date supplies a balance anchor. The owner enters **starting cash in hand** (₹0 is allowed).

### 4.7 Deduplication Order
1. `source_message_id` (Message-ID header, unique). 2. `upi_ref` + amount + direction. 3. Fuzzy: same amount, direction, counterparty and within 2 minutes, flagged `possible_duplicate` and never auto-merged. POS alerts have no reference, so they rely on 1 and 3 only.

---

## 5. Functional Specification

### 5.1 Transactions
- **FR-TXN-1** Fields: direction, amount, occurred_at, account, category, source (`email|statement|manual`), status, optional counterparty, channel, note, tags.
- **FR-TXN-2** Statuses: `confirmed`, `needs_review`, `void`.
- **FR-TXN-3** The user can create, edit, delete (soft, undoable for 30 days), split, bulk-edit (category, tag, reimbursable) and link transactions.
- **FR-TXN-4** Feed: infinite scroll grouped by day, filters (date, category, direction, account, source, status, amount, counterparty, tag, audited state), text search, sort.
- **FR-TXN-5** Every transaction has an **audit trail** (email, rule, user, reconciliation).
- **FR-TXN-6** **Swipe actions** on mobile: swipe right to categorize, swipe left for "Reimbursable (Mom)", "Split" and "Delete". Desktop shows the same as hover buttons and a context menu.
- **FR-TXN-7** **Calendar view:** month grid with each day's net spend, and tapping a day lists its transactions.

### 5.2 Categories `[Owner Decision]`
Seed set (all editable, mergeable, archivable, never hard-deleted while referenced):
- **Expense:** Lunch & Food, Food with Friends, Travel, Petrol, Groceries & Home, Subscriptions, Shopping, Health, Education, Bills & Recharge, Misc.
- **Income:** Stipend, Cashback & Rewards, Family & Friends, Other Income.
- **Investment:** SIP.
- **System** (required by features, hidden from budgets): Uncategorized, Cash Withdrawal (`transfer`), Own-account Transfer (`transfer`), Cash: Unaccounted, Refund, Reimbursement Received, Friend Repayment.

Category types: `expense | income | investment | transfer`. Transfers are excluded from income and expense totals. Investments appear as investing, not spending. Optional parent category (one level).

### 5.3 Rules Engine
- **FR-RUL-1** Rule = `name, priority (drag order), enabled, match_mode (ALL|ANY), conditions[], actions`.
- **FR-RUL-2** Condition fields: direction; amount (equals, between, ≥, ≤); counterparty **name** (equals, contains, regex); counterparty **UPI ID** (for future banks and statement narration, since Canara emails carry none); description or narration text; account; channel (UPI, POS, ATM, …); day of month; weekday; time of day.
- **FR-RUL-3** Actions: set category, add tags, mark reimbursable (person), set counterparty display name, mark as transfer.
- **FR-RUL-4** **Evaluation (deterministic)** `[Owner Decision]`:
  1. Collect all enabled matching rules.
  2. Order by **specificity score** descending. Weights: amount equals = 3, name/UPI ID equals = 3, between = 2, contains/regex/other = 1, summed across conditions.
  3. Ties → **priority** (the user's drag order) → creation date.
  4. The top rule sets the category. Other matching rules may add tags only.
- **FR-RUL-5** A manually set category is never changed by rules unless the user runs "Re-apply rules" and opts in.
- **FR-RUL-6** **Create rule from transaction:** "Always categorize like this" pre-fills a rule (payee, optional amount) and offers retroactive application.
- **FR-RUL-7** **Dry-run preview** (count and sample) before saving or applying retroactively. Retroactive application is a batch that can be **undone**.
- **FR-RUL-8** Rules page shows hit count, last hit and a **shadowed rule warning** (a rule that can never win or match).
- **FR-RUL-9** **Suggestions** `[Owner Decision]`: after the same counterparty is categorized by hand twice with the same category, offer a rule.
- **FR-RUL-10** Example rules that MUST work: `name contains "CANTEEN" → Lunch & Food`; `amount = 100.00 AND name = "<SIP platform>" → SIP`; `direction = credit AND name contains "<Mom's name>" → Reimbursement Received`; `channel = POS AND amount between 30–120 → Lunch & Food`.

### 5.4 New and Unknown Payees `[Owner Decision]`
A transaction with no matching rule is logged immediately as **Uncategorized**, so totals stay complete, and appears in **Needs attention**. POS alerts have no merchant name, so they will often land here until the statement enriches them (6.5).

### 5.5 Cash & ATM `[Owner Decision]`
- **FR-CSH-1** A **Cash Wallet** account exists from the start. The owner enters starting cash.
- **FR-CSH-2** A bank debit with channel `ATM` (or matching configurable keywords such as `ATM`, `ATW`, `NWD`, `CASH WDL`) creates a **transfer**: bank debit plus Cash Wallet credit, linked by `transfer_group_id`, category *Cash Withdrawal*. It is **not** an expense.
- **FR-CSH-3** **"+ Cash" quick entry** (floating button): large keypad, amount, category chips (recent and frequent first), optional note, date defaulting to now, at most 3 taps after the amount. Works offline.
- **FR-CSH-4** Three logging styles are supported at once, with no mode switch needed:
  1. log each spend,
  2. log only large or reimbursable ones,
  3. **weekly cash count:** the owner enters the cash physically in hand, and the difference from the computed balance is booked as an adjustment in **Cash: Unaccounted** (an expense if cash is short, a correction if it is over).
- **FR-CSH-5** Cash balance = starting cash + withdrawals + cash received − cash spent − adjustments. A warning shows if it would go negative.
- **FR-CSH-6** The dashboard shows "Count your cash" as an attention item if the last count is older than 7 days. This is not a notification.
- **FR-CSH-7** Cash transactions never appear as reconciliation conflicts. The ATM bank debit itself is reconciled.
- **FR-CSH-8** Cash received (for example from a friend) can be logged as cash income into the Cash Wallet.
- **FR-CSH-9 Offline:** entries are stored in IndexedDB with client-generated UUIDs and synced when online (idempotent by UUID). A badge shows pending sync.

### 5.6 Income and Credits `[Owner Decision]`
- Every credit not linked to a claim or an expense is automatically categorized **Family & Friends** (income) with `category_source=default`. Rules can send known payers to Stipend, Cashback & Rewards, or other categories, and the owner can re-tag any credit.
- Credits linked to a claim (Mom) or to an expense (friend repayment) are not income.
- A credit from a payee that had a debit within 30 days shows a non-intrusive **"Possible refund or repayment? Link it"** chip. It does not change the category until the owner links it.
- Stipend tracking and late-stipend warnings are out of scope.

### 5.7 Reimbursements and Friend Repayments
- **FR-REI-1** Any expense can be flagged **Reimbursable by** a person (default "Mom"; people are user-defined). Rules can set this automatically (for example every *Groceries & Home* expense).
- **FR-REI-2** **Claims page:** one running list per person with all open items and a total "Mom owes you ₹X".
- **FR-REI-3** **Lump-sum settlement** `[Owner Decision]` (irregular timing and amounts): when a credit arrives, the owner starts "Settle", picks **Auto (oldest first)** or **Manual (choose items)**. Partial payment leaves the remaining balance open. Any excess is shown as an unallocated credit. The credit is categorized *Reimbursement Received*, not income.
- **FR-REI-4** **Copyable summary:** "Mom owes ₹X for these items", as formatted text and an image, generated on demand.
- **FR-REI-5** **Friend repayments** `[Owner Decision]`: the owner links one or more credits to an expense. The expense's **net cost** is reduced and the credits are categorized *Friend Repayment*, not income. Example: dinner ₹1,200 with three ₹300 repayments shows net ₹300.
- **FR-REI-6** Analytics offer **Gross / Net** toggle. Default: Net.
- **FR-REI-7** A claim can be written off, which turns the remainder into ordinary spend.
- **FR-REI-8** Refunds: a credit linked to an earlier debit as *Refund* reduces net spend in the original category.

### 5.8 Recurring Items & SIP `[Owner Decision]`
- A **Recurring** list shows expected repeating items (name, expected amount, usual day, tolerance, category) and each month's status (`received | missing | late`), computed at read time.
- **SIP method undecided:** support both. (a) UPI payment: caught from the alert email, linked via rule. (b) Bank auto-debit: may send no email, so it is caught from the **statement** (statement-only line → user confirms → "Always treat as SIP" rule).
- A **"SIP not debited this month"** attention item can be enabled in Settings. Default off until the method is chosen.
- Optional auto-detection suggests recurring items after 3 consecutive months of a similar payee and amount.

### 5.9 Budgets `[Owner Decision]`
- Optional monthly budget per category or overall, shown as **live progress bars** on the dashboard and Insights. There are **no alerts, banners or notifications** when thresholds are crossed. Colour changes (for example amber at 80 %, red at 100 %) are the only signal.

### 5.10 Dashboard `[Owner Decision]`
1. **Month summary:** income, spending, SIP, net savings, with a month selector (calendar month).
2. **Spending by category:** donut and bar charts, tap-through to the filtered list.
3. **Daily spending trend.**
4. **Cash in hand** and **Mom owes you** tiles.
5. **Needs attention** card (see 5.11).
6. **Budget progress bars.**

Also included from the UI research `[Owner Decision]`: **calendar view** (5.1), **cash-flow bar** (income vs spending with the remainder), **recurring list** (5.8), **swipe actions** (5.1), and **tap-through** on every chart.

### 5.11 "Needs Attention" (replaces all notifications) `[Owner Decision]`
No push, no email digests. The card lists, with counts and deep links:
- Unparsed or failed emails
- Uncategorized transactions
- Possible duplicates and unverified senders
- Possible refunds or repayments awaiting a link
- Statement conflicts waiting for a decision, and "Upload last month's statement" (from the 3rd of the month if none is uploaded)
- Cash count due
- No alerts received for N days (forwarding may have stopped)
- Backup due (monthly)
- Storage above 80 % of the free limit
- SIP not debited (if enabled)

### 5.12 Export & Backup `[Owner Decision]`
- **Export** button: full download (transactions, categories, rules, claims, settings) as JSON, plus CSV of transactions, with an optional **passphrase** to encrypt the file.
- **Monthly "Backup due" card:** appears if the last export is older than 30 days, with a one-click download. A browser cannot save to the laptop silently, so the owner clicks it once a month.
- **Delete-all-data** and **disconnect forwarding** (rotates the inbound address) are available in Settings.

---

## 6. Monthly PDF Statement Upload & Reconciliation

### 6.1 Import `[Owner Decision: PDF only]`
- **FR-STM-1** Accept text-based **PDF**. Scanned (image) PDFs show a clear "not supported" error.
- **FR-STM-2** **Password:** prompt at upload if the PDF is encrypted. The password is used in memory only and **not stored** (an opt-in toggle may store it encrypted). Never log or echo it.
- **FR-STM-3** **Canara profile** `[TBD-Template]`: awaiting a password-free sample PDF. The framework is a profile defining row patterns, date formats, debit/credit representation, multi-line narration joining, header/footer skipping and opening/closing balance location.
- **FR-STM-4** **Narration extraction** `[TBD-Template]`: pull UPI ref, payee name, UPI ID and channel from narration text.
- **FR-STM-5** **Preview before commit:** parsed line count, detected period, total debits and credits, opening and closing balance, and unparseable rows. The owner confirms.
- **FR-STM-6** **File-level idempotency:** hash the file. A re-upload offers to open the existing reconciliation. Overlapping periods are deduplicated by (date, amount, ref, balance).
- **FR-STM-7** **Integrity check:** verify `opening + credits − debits = closing`, and that running balances follow line to line. A failure is shown as a parse warning before reconciliation, and rows that fail to parse block "Audit complete" until resolved or explicitly ignored.
- **FR-STM-8** `[Proposed Default]` The **original PDF is not stored** (privacy and the 1 GB free database). Parsed lines and the file hash are kept. An option to keep an encrypted copy exists.
- **FR-STM-9** Lines dated before the tracking start date are skipped.

### 6.2 Matching `[Owner Decision]`
Scope: ledger transactions on the bank account in the statement period (plus the tolerance at each end). Each side matches at most once.

| Pass | Rule | Outcome |
|---|---|---|
| 1 | Same `upi_ref` and direction | Matched. Amount differs → `AMOUNT_MISMATCH`. Date differs beyond tolerance → `DATE_MISMATCH` |
| 2 | Same direction, **exact amount**, date within **±1 day**, name similarity ≥ 0.6 | Matched |
| 3 | Same direction, exact amount, date within ±1 day, no usable name (POS) | Matched, flagged *low confidence* |
| 4 | Several candidates tie | `AMBIGUOUS_MATCH`. The owner picks |
| 5 | Leftover statement lines | `MISSING_IN_APP` |
| 6 | Leftover ledger transactions in the period | `MISSING_IN_STATEMENT` |

Tolerances (date ±1 day, amount exact, similarity 0.6) are configurable in Settings. Near-equal amounts become `AMOUNT_MISMATCH` suggestions, never automatic matches. Dates compare the body date to the statement date.

### 6.3 Conflict Types
The owner decides **every** one. A recommended action is highlighted but **nothing is pre-applied** `[Owner Decision]`.

| Code | Meaning | Owner's choices |
|---|---|---|
| `MISSING_IN_APP` | Statement line with no ledger entry (missed email, charge, mandate) | Create transaction (rules applied, otherwise Uncategorized) · Link to an existing manual entry · Ignore (with reason) · Create rule (for example SIP auto-debit) |
| `MISSING_IN_STATEMENT` | Ledger entry absent from the statement | Keep (check next statement) · Mark failed or void · Delete as duplicate |
| `AMOUNT_MISMATCH` | Matched, amounts differ | Use statement amount · Keep ledger amount (add note) |
| `DATE_MISMATCH` | Matched, dates differ beyond tolerance | Use statement date · Keep · Re-match |
| `DUPLICATE_IN_APP` | Two ledger entries match one line | Merge (keeps category and notes) · Keep both · Delete one |
| `DUPLICATE_IN_STATEMENT` | Two identical statement lines | Confirm as two real payments · Mark bank duplicate |
| `AMBIGUOUS_MATCH` | Multiple candidates | Pick the pairing |
| `REVERSAL_PAIR` | Debit plus matching credit | Confirm reversal (net zero) · Treat as separate · Dismiss |
| `UNLOGGED_CASH_WITHDRAWAL` | ATM line with no Cash Wallet credit | Create Bank → Cash transfer · Treat as expense · Ignore |
| `DIRECTION_MISMATCH` | Same reference, opposite direction | Fix direction · Treat as reversal |
| `BALANCE_MISMATCH` | Running balance does not tie | Shows the first line where it breaks |

Bank charges, interest and mandates appear as `MISSING_IN_APP` with a charge or mandate hint.

### 6.4 Conflict Resolution UI
- Header: period, totals, % matched, conflicts by type.
- **Desktop:** two panes (Statement lines ⇄ Ledger transactions), conflicts grouped by type, diff highlighting. **Mobile:** one conflict card at a time, with progress.
- **Bulk actions** exist (for example "Create all missing as transactions"), but are explicit, previewed and confirmed by the owner, so they remain "owner decides".
- Every resolution is logged, **undoable**, and the session is **resumable** across devices.

### 6.5 Audited Badges, No Locks `[Owner Decision]`
- **No month or transaction is ever locked.**
- A transaction matched in a reconciliation shows an **"Audited ✓" badge**.
- If the owner later changes its **amount, date or direction**, the badge becomes **"Edited after audit"** (category, note and tag edits do not affect it). Implementation: store an audit fingerprint of (amount, date, direction) at match time and compare on edit.
- After resolving all conflicts, the owner presses **"Mark audit complete"**, which shows an "Audited" badge on the month and statement. Unresolved conflicts can be explicitly accepted with a note.
- **Enrichment:** when a match has an empty `counterparty_raw` (typical for POS alerts), the statement narration fills it, with an audit-trail entry. This never changes amount, date or category, and so counts as non-conflicting.

---

## 7. UI / UX Specification

### 7.1 Global
- Responsive and **mobile-first** (breakpoints about 640 / 1024 px). Desktop: left sidebar. Mobile: bottom tab bar (Home, Transactions, **+ Cash**, Insights, More).
- **Theme** `[Owner Decision]`: light and dark following the device, with a manual toggle. One accent colour `[Proposed Default: emerald/teal]`, soft category colours in charts, tabular numerals for amounts, and colour never the only signal.
- Skeletons, optimistic updates, undo toasts, helpful empty states, WCAG 2.1 AA.
- **PWA:** installable, offline read of recent data, offline cash entry queue. **No push notifications.**

### 7.2 Screens
1. **Login:** Google sign-in, then PIN.
2. **Dashboard** (5.10).
3. **Transactions:** feed, calendar toggle, filters, search, swipe actions, detail sheet (edit, split, link, create rule, audit trail, cleaned source email).
4. **Add:** "+ Cash", expense, income, transfer.
5. **Insights:** charts, cash-flow bar, category trends, budgets.
6. **Categories, Rules** (drag to reorder, dry-run preview, shadow warnings).
7. **Claims:** per person, settle flow, copyable summary.
8. **Recurring.**
9. **Reconciliation:** statement list, upload wizard, conflict workspace.
10. **Needs attention.**
11. **Settings:** profile, tracking start date, ingestion (inbound address, forwarding status, Gmail confirmation code), templates and test console, statement profile, tolerances, cash options, PIN and auto-lock, theme, retention, export and backup, delete-all.

---

## 8. Data Model (Overview)

All tables: `id (uuid)`, `user_id`, `created_at`, `updated_at`.

| Table | Key columns |
|---|---|
| `users` | email, timezone, tracking_start_date, settings JSONB (tolerances, retention, auto-lock minutes, feature toggles) |
| `accounts` | type (`bank|cash`), name, last_digits, opening_balance_minor, is_active |
| `categories` | name, type, parent_id, icon, color, is_system, is_archived, sort_order |
| `counterparties` | display_name, normalized_key, default_category_id · `counterparty_identifiers(kind: name/vpa, value)` |
| `transactions` | account_id, direction, amount_minor, occurred_at, txn_date, time_estimated, counterparty_id, counterparty_raw, upi_ref, channel, memo, note, category_id, category_source (`rule|manual|default|imported`), applied_rule_id, source, status, sender_verified, possible_duplicate, balance_after_minor, transfer_group_id, linked_transaction_id, reconciliation_state (`none|audited|edited_after_audit`), audit_fingerprint, tags text[], deleted_at |
| `transaction_splits` | transaction_id, category_id, amount_minor, note |
| `rules` | name, priority, enabled, match_mode, conditions JSONB, actions JSONB, specificity_score, hit_count, last_hit_at |
| `rule_apply_batches` | rule_id, affected_ids[], applied_at, undone_at |
| `source_emails` | message_id (unique), received_at, sender_verified, cleaned_body_enc, parse_status (`parsed|failed|ignored_before_start`), error, template_id |
| `parser_templates` | name, subject_pattern, body_pattern, field_map JSONB, channel_hint, is_active, version |
| `statements` | account_id, file_hash (unique), period_start, period_end, opening_balance_minor, closing_balance_minor, status, audit_complete_at, file_blob_ref_enc? |
| `statement_lines` | statement_id, line_no, date, narration, ref, debit_minor, credit_minor, balance_minor, parsed_name, parsed_vpa, channel |
| `reconciliation_matches` | statement_line_id, transaction_id, pass, confidence, resolved_by |
| `reconciliation_conflicts` | statement_id, type, statement_line_id?, transaction_ids[], status, resolution, resolved_at, note |
| `people` / `claims` / `claim_items` / `claim_settlements` | person · open expenses with amount · credit allocations |
| `friend_repayment_links` | expense_transaction_id, credit_transaction_id, amount_minor |
| `recurring_items` | name, expected_amount_minor, amount_tolerance, day_of_month, day_tolerance, category_id, matcher |
| `budgets` | category_id (nullable for overall), amount_minor |
| `cash_counts` | counted_at, counted_minor, expected_minor, adjustment_transaction_id |
| `audit_log` | entity, entity_id, action, before JSONB, after JSONB, actor (`user|rule|email|reconciliation|system`) |
| `ingestion_state` | inbound_address_hash, hmac_secret_ref, last_received_at |

**Constraints:** unique (`user_id`, `source_emails.message_id`); unique (`user_id`, `statements.file_hash`); partial unique on (`user_id`, `upi_ref`, `direction`, `amount_minor`) where `upi_ref` is not null and not deleted; `CHECK (amount_minor > 0)`; splits sum exactly to the parent; transfer groups net to zero.

---

## 9. Edge Cases & Business Rules

| # | Scenario | Required behaviour |
|---|---|---|
| E1 | Same email delivered twice | Idempotent by Message-ID |
| E2 | Forwarding stops or Gmail filter breaks | "No alerts for N days" attention item. The statement audit surfaces gaps |
| E3 | Two identical real payments (two ₹20 teas) | Not merged automatically. Flagged only if within 2 minutes with no reference. User can confirm "separate" |
| E4 | POS alert has no merchant or reference | Match on amount and date only, flagged low confidence, enrich from the statement narration |
| E5 | Debit email, then failure and reversal credit | `REVERSAL_PAIR`, net zero |
| E6 | Email at 11:58 PM, statement dated next day | ±1 day tolerance |
| E7 | Bank changes alert wording | Failure queue, edit template in test console, re-parse |
| E8 | Alert for a different account (last digits differ) | Needs attention |
| E9 | Email dated before the tracking start date | Recorded as `ignored_before_start`, no transaction |
| E10 | Statement overlaps a previous one | Deduplicate lines |
| E11 | User edits amount or date of an audited transaction | Badge becomes "Edited after audit". Nothing is blocked |
| E12 | Unmatched credit | Counted as *Family & Friends* income, with a "link it" chip if a refund or repayment is possible |
| E13 | Mom pays a lump sum covering several claims | Oldest-first or manual allocation, remainder stays open |
| E14 | Cash withdrawn and never logged as spent | Stays in Cash Wallet until the weekly count books the gap as Cash: Unaccounted |
| E15 | Offline cash entry synced twice | Idempotent by client UUID |
| E16 | Forged email sent to the secret address | HMAC, sender check and DKIM flag. The statement audit exposes anything fake |
| E17 | Database near the free storage cap | Storage meter at 80 %. When writes are refused, show a banner and offer export |
| E18 | Wrong PIN repeatedly | After 5 failures, the app requires Google sign-in again to reset the PIN |
| E19 | Unparseable statement rows | Shown in preview. "Audit complete" blocked until resolved or ignored |
| E20 | Category deleted while in use | Block. Offer archive or reassign |

---

## 10. Security & Privacy

- **No access to the owner's inbox:** only forwarded bank alerts reach the app (or, in the fallback, a dedicated alerts-only mailbox).
- **Authentication:** Google OIDC with an email allow-list, secure HTTP-only SameSite cookies. 30-day idle expiry `[Proposed Default]`.
- **PIN lock** `[Owner Decision]`: a **device-side UI lock**. The PIN is hashed (PBKDF2 or Argon2 via WebCrypto) and stored on the device only. The app locks after a configurable inactivity time (default 5 minutes). The PIN is **not** the server credential, the Google session is. Five wrong tries force a fresh Google sign-in.
- **Encryption:** AES-256-GCM at app level for the cleaned email copies, optional stored statement password and any stored PDF, with the key in `APP_ENCRYPTION_KEY`. **Amounts, dates and payee names are stored in readable form**, because the server must compute totals, rules and matching. This is the honest limit of "encryption on free hosting".
- **Transport and web:** HTTPS, HSTS, strict CSP, CSRF protection.
- **Webhook:** HMAC, timestamp window, replay protection, rate limiting.
- **Data minimization:** only the last digits of the account, no OTPs, no links, no full HTML bodies.
- **Logs:** PII-scrubbed. No amounts or payees in error trackers. No third-party analytics.
- **User control:** full export, delete-all, rotate the inbound address, retention setting.
- **Account hygiene:** enable 2-step verification on Google, Vercel, Neon and Cloudflare.

---

## 11. Non-Functional Requirements

| Area | Target |
|---|---|
| Ingestion latency | p95 < 60 s from delivery to visible transaction (subject to Gmail forwarding delay) |
| UI performance | LCP < 2.5 s on a mid-range Android over 4G. Virtualized lists for 5,000+ rows |
| Reconciliation | 2,000 statement lines in < 30 s |
| Availability | Best effort (free tier). No data loss: duplicates are safe, missed days are caught by the statement audit |
| Browsers | Latest Chrome, Edge, Safari, Firefox. Android Chrome for the PWA |
| Accessibility | WCAG 2.1 AA |
| i18n | English UI. Indian formats. Strings externalized |
| Integrity | Multi-row changes (splits, transfers, merges, settlements) run in DB transactions |

---

## 12. Setup & Deployment

### 12.1 Prerequisites
Node 20+, pnpm, a Neon account, a Vercel account, a Google Cloud project (OAuth client for sign-in only, no Gmail scopes), a Cloudflare account and a domain (primary route), or a dedicated alerts-only Gmail account (fallback).

### 12.2 Environment Variables
`DATABASE_URL`, `AUTH_SECRET`, `AUTH_ALLOWED_EMAILS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_ENCRYPTION_KEY` (32 bytes, base64), `INGEST_HMAC_SECRET`, `INBOUND_ADDRESS`, `CRON_SECRET`, `APP_BASE_URL`.

### 12.3 Steps
1. Clone, `pnpm install`, `pnpm db:migrate`, `pnpm db:seed` (categories, Cash Wallet, Canara templates T1 and T2).
2. Configure Google OAuth for sign-in only.
3. Deploy to Vercel. Create the weekly retention cron.
4. Set up the inbound route: the dedicated alerts-only Gmail with the Apps Script relay (current choice), or Cloudflare Email Routing + Worker with the HMAC secret (needs a domain whose DNS is on Cloudflare).
5. First login: set the **tracking start date** and starting cash, then set the PIN.
6. In Gmail: add the forwarding address, enter the confirmation code shown in Settings, then create the filter `from:canarabank@canarabank.com` → forward.
7. Paste the three sample emails into the **test console** to confirm parsing (Appendix A).
8. **Verify small payments:** make a ₹1–₹10 UPI payment and confirm that an email arrives and appears in the app.
9. Install the PWA ("Add to Home Screen").

### 12.4 Environments
`local` → `preview` (Neon branch per PR) → `production`. Forward-only migrations, run in CI.

---

## 13. Delivery Milestones `[Owner Decision]`

| Phase | Scope |
|---|---|
| **M0** | Scaffold, Google auth and PIN lock, schema, design system, PWA shell, theme |
| **M1** | **Email logging:** forwarding intake, Canara templates T1 and T2, test console, Needs attention, transaction feed and detail, categories, **rules engine**, tracking start date |
| **M2** | **Cash:** Cash Wallet, "+ Cash" quick entry with offline sync, ATM transfers, weekly cash count |
| **M3** | **Dashboard and charts:** summary, category charts, daily trend, cash-flow bar, calendar view, budgets (no alerts), recurring list, swipe actions, storage meter |
| **M4** | **Claims and friend repayments:** Mom claims, lump-sum settlement, copyable summary, repayment links, refunds |
| **M5** | **Statement audit:** PDF import with password, Canara profile, matching, conflict workspace, Audited badges, backup export |
| **M6** | Hardening, accessibility, performance, documentation |

---

## 14. Testing & Acceptance

- **Unit:** the three Canara fixtures (Appendix A), including glued-balance and link-wrapper variants, Indian amounts and DD/MM/YY dates, rule precedence and specificity, matching passes, split and transfer invariants.
- **Property tests:** duplicated and shuffled delivery never creates duplicates, and money arithmetic never uses floats.
- **Integration:** signed webhook with replay attempts, sender-check rejection, statement import through to audit complete.
- **E2E (Playwright, mobile and desktop):** onboarding, cash entry offline then sync, rule creation with dry run, Mom settlement, a full reconciliation covering every conflict type, and the "Edited after audit" badge.

**Definition of Done (v1):**
1. A real Canara UPI debit and credit appear in the app within about a minute, categorized by rules where they match, with no duplicates after forced redelivery.
2. POS alerts (no payee) are handled without errors.
3. The owner can log cash in 3 taps offline, and ATM withdrawals flow to the Cash Wallet.
4. Mom's lump-sum settlement and friend repayments work end to end.
5. A real monthly PDF statement imports (with password), and every conflict type can be resolved by the owner. The "Audited" and "Edited after audit" badges behave as specified.
6. Monthly backup download works, and the PWA is usable on a 360 px screen.

---

## Appendix A: Parser Fixtures (as supplied by the owner)

Fixtures must be stored under `tests/fixtures/emails/`. Real emails may include link-wrapper artifacts such as `[753.30.To](http://753.30.to/)` where the plain text reads `753.30.To report fraud`. Both forms MUST parse.

**A1: UPI debit** (subject `UPI/IMPS/MB Transaction Alert`, received 16 Dec 2026 13:24)
> An amount of INR 165.00 has been DEBITED on 16/12/26 from your account XXX516 to V N SAHAD with UPI Ref No.:132351520100. Total Available Balance INR 753.30. To report fraud & stop further debit transaction, Call : 18001030.

Expected: `direction=debit, amount_minor=16500, txn_date=2026-12-16, channel=UPI, counterparty_raw="V N SAHAD", upi_ref="132351520100", account_last3="516", balance_after_minor=75330`.

**A2: UPI credit** (same subject, received 28 Nov 2026 13:36)
> An amount of INR 33.10 has been CREDITED on 28/11/26 to your account  XXX516 from JISHA RAJ with UPI Ref No.:633297276066. Total Available Balance INR 238.42.If you are not expecting this credit or suspect any fraudulent activity, please contact: 18001030

Expected: `direction=credit, amount_minor=3310, txn_date=2026-11-28, channel=UPI, counterparty_raw="JISHA RAJ", upi_ref="633297276066", account_last3="516", balance_after_minor=23842`. Note the double space after "account" and the glued `238.42.If`.

**A3: POS debit** (subject `ATM/IMPS/UPI Transaction Alert`, received 3 Oct 2026 13:45)
> A/C XXX516 linked to card  debited Rs INR 336.00 on 03/10/26 POS txn.Avl Bal is Rs INR 714.90. To report fraud & stop further debit SMS SUSPECT to 56161.

Expected: `direction=debit, amount_minor=33600, txn_date=2026-10-03, channel=POS, counterparty_raw=null, upi_ref=null, account_last3="516", balance_after_minor=71490`. Each email also carries long account-blocking boilerplate that MUST be removed from the stored cleaned copy.

## Appendix B: Inputs Still Needed from the Owner

1. A **password-free Canara statement PDF** (about 15–20 rows including UPI debit, UPI credit, POS and, if possible, an ATM withdrawal or a bank charge), with personal details replaced by XXXX. Needed for FR-STM-3 and FR-STM-4.
2. Sample alerts for: **ATM withdrawal, failed or reversed UPI, auto-debit or mandate, bank charges**, and any IMPS/NEFT alert without a UPI reference.
3. Confirmation that **tiny UPI payments** (₹1–₹20) really send an email (12.3 step 8).
4. **A domain** for the Cloudflare inbound route, or approval of the dedicated alerts-only mailbox fallback.
5. The **SIP method** once decided, and the platform name for the rule.
6. **Mom's name** as it appears in credits, and the payee names of regular places (canteen, petrol pump) for starter rules.
7. **The tracking start date** and starting cash.
