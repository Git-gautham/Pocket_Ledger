# PocketLedger

Personal finance tracker for one Canara Bank account. Bank alert emails become categorized
transactions automatically; cash, claims and the monthly statement audit follow in later milestones.

The full specification is in [SPEC.md](SPEC.md).

## Status

| Milestone | Scope | State |
|---|---|---|
| M0 | Scaffold, Google sign-in + PIN lock, schema, design system, PWA shell, theme | Done |
| M1 | Email logging: signed intake, Canara templates T1/T2, test console, Needs attention, feed + detail, categories, rules engine, tracking start date | Done |
| M2 | Cash wallet, "+ Cash" with offline sync, ATM transfers, weekly cash count | Done |
| M3 | Dashboard charts, calendar, budgets, recurring list, swipe actions | Done |
| M4 | Claims and friend repayments | Done |
| M5 | Statement audit | Done |
| M6 | Hardening: backup and delete-all, strict CSP, accessibility pass, speed checks, docs | Done |

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · Drizzle ORM · PostgreSQL (Neon) · Auth.js v5 (Google) · Vitest.
Local development and tests run on embedded Postgres ([PGlite](https://pglite.dev)), so no database server is needed.

## How alerts reach the app (free route, no domain)

```
Canara alert ─► your Gmail ─(filter: forward)─► alerts-only Gmail ─(Apps Script, every minute)─► POST /api/ingest/email (HMAC)
```

- Your personal inbox is never read by the app. Only a script running **inside the separate alerts-only Gmail** sees mail, and it only relays messages from `canarabank@canarabank.com` and Gmail's forwarding-confirmation sender.
- The webhook checks the HMAC signature, a 5-minute timestamp window, the sender, and the DKIM result, and is idempotent by Message-ID and UPI reference.
- Code: [integrations/apps-script/Code.gs](integrations/apps-script/Code.gs). Alternative route for later (needs a domain on Cloudflare DNS): [integrations/cloudflare-worker](integrations/cloudflare-worker).

## Local development

```bash
corepack enable          # or prefix commands with "corepack pnpm"
pnpm install
cp .env.example .env     # DATABASE_URL=pglite:./.pglite works out of the box
pnpm keys                # prints AUTH_SECRET, APP_ENCRYPTION_KEY, INGEST_HMAC_SECRET, CRON_SECRET; paste into .env
pnpm db:migrate
pnpm db:seed             # categories, Canara Bank + Cash Wallet accounts, templates T1/T2
pnpm dev
```

Send a sample alert to the running app (signed like the real relay):

```bash
pnpm tsx scripts/send-fixture.ts tests/fixtures/emails/a1-upi-debit.eml http://localhost:3000
```

Tests: `pnpm test` (parser fixtures from Appendix A, rules engine precedence, ingestion end to end on PGlite, webhook signatures, cash balance, offline sync idempotency and cash counts, dashboard sums, budgets and recurring detection).

## Cash (M2)

- **+ Add** (floating button on desktop, centre tab on mobile): pick Cash or Bank, type the amount on the keypad, tap a category chip (your most used come first), tap Save. Spent or Received, optional note and time.
- **Bank entries by hand**: when you log a bank payment yourself, the alert email or statement line that arrives later for it (same amount and direction, within a day) fills in that entry instead of adding it again. Your category, note and tags are kept. A bank entry typed after its alert already arrived is flagged as a possible duplicate.
- Entries are written to an IndexedDB outbox on the device first, then sent to `/api/cash/sync`. Offline entries wait there with a "waiting to sync" badge and go out automatically when the device is back online. Each entry has its own UUID, so a retry can never create a duplicate.
- ATM withdrawals from bank alerts move money into the Cash Wallet as a transfer, not spending.
- **Cash page**: balance = starting cash + ATM withdrawals + cash received − cash spent − count adjustments, with a warning if it would go below ₹0.
- **Count your cash**: enter what's physically in your wallet. A shortfall is booked as *Cash: Unaccounted*; an excess as a correction. Needs attention reminds you when the last count is more than 7 days old.

## Dashboard and insights (M3)

- **Home** shows one month at a time (arrows to go back): income, spending, SIP and net savings; a bar of where the income went (spent, SIP, left over); the top categories; daily spending with the month's average; budget bars; cash in hand; the database size against the free 1 GB; and recurring items still due.
- Every chart has a hover or tap tooltip and a **Show as table** option. Tapping a category or a day opens those transactions.
- Charts are drawn by hand in SVG and HTML, with no chart library. The spec's category donut is replaced by ranked bars, which are easier to compare.
- **Insights**: every category for the month with its share, plus the last 6 months for each category.
- **Transactions → Calendar**: the month as a grid, darker days had more spending; tap a day to list it.
- **Budgets**: monthly amounts per category and overall. They only draw bars, with Near at 80% and Over at 100%; there are no alerts.
- **Recurring**: expected items (amount, day, payee or category) marked Done, Upcoming, Late or Missed for the month. Payees paid once a month for 3 months at a steady amount are suggested.
- **Swipe** a transaction on a phone: right to pick a category, left for Details or Delete. With a mouse, a Delete button shows on hover. Delete always offers **Undo**.

## Claims, repayments and splits (M4)

- **Claims** (spends someone will pay you back for). Mark a spend from its page, swipe it left on a phone and tap **Mom**, or add "mark reimbursable by" to a rule. The Claims page shows "Mom owes you ₹X", the open items, a summary you can copy, and an image you can save or share. Add more people there.
- **Settling**: open the credit Mom sent and choose **Settles a claim**. It pays off the oldest items first, or you pick amounts per item. A partial payment leaves the rest open; anything extra is kept as unallocated. The credit becomes Reimbursement Received and is never counted as income. **Undo settlement** reverses it, and unpaid items can be **written off**.
- **Friend repayments and refunds**: open the credit and choose **Pays back an expense**, then the spend (spends to the same payee are starred) and an optional amount. A ₹1,200 dinner with three ₹300 repayments shows a net cost of ₹300. A credit from someone you paid in the last 30 days gets a "Link it" chip, and appears under Needs attention.
- **Split** a spend across categories from its page; the parts must add up to the total.
- **Net and Gross**: Home and Insights show net spending by default (repayments, refunds and claims taken off). The toggle on Insights shows gross.

## Monthly statement audit (M5)

- **Statements → Upload**: pick the Canara e-passbook PDF. It's opened in your browser with pdf.js; only the text positions and a SHA-256 of the file reach the server. The PDF and its password are never uploaded or stored. Scanned PDFs are refused with a clear message.
- A **preview** shows the period, line count, money in and out, opening and closing balance, and rows that couldn't be read. It checks that the running balance adds up. Lines before the tracking start date, and lines already imported from an overlapping statement, are skipped. Uploading the same file again opens the existing audit.
- **Matching**: same UPI reference first; then exact amount, date within ±1 day and a similar payee name; then exact amount and date alone (marked low confidence). Tolerances are in Settings.
- **Every difference is yours to decide**: missing in the app (add it, link it, or ignore with a reason), missing from the statement (keep, mark failed, delete), amount or date differences, duplicates, reversals, ATM withdrawals not in the cash wallet, and more. The recommended choice is highlighted but never applied for you. Every decision can be undone. On a phone the differences come one card at a time.
- Matched entries get an **Audited ✓** badge. Changing an audited entry's amount, date or direction turns it into **Edited after audit**. Nothing is ever locked. Empty payees (for example card payments) are filled from the statement narration.
- **Mark audit complete** needs every difference decided, or a note accepting the rest. From the 3rd of each month, Needs attention reminds you to upload last month's statement.
- The parser lives in `src/lib/statements/parse.ts` (a `StatementParser` profile). Test fixtures in `tests/fixtures/canara.ts` copy the e-passbook layout with made-up data.

## Backup and your data (M6)

- **Settings → Backup and data → Download full backup** saves everything (transactions, categories, rules, claims, statements, settings) as one JSON file. **Transactions as CSV** gives a spreadsheet; cells that start with `=`, `+`, `-` or `@` get a leading `'` so a spreadsheet can't run them as formulas.
- Add a **passphrase** to lock either file before it's saved. Locking happens in the browser (PBKDF2-SHA256 with 310,000 rounds, then AES-256-GCM), so the passphrase never reaches the server. The file ends in `.locked`; open it again under **Open a locked backup**. A lost passphrase can't be recovered.
- A browser can't save to your laptop on its own, so **Needs attention** shows *Backup due* when your last download is more than 30 days old.
- **Delete all data** (type `DELETE`) removes every row the app holds for you, clears any offline cash entries waiting on this device, and starts setup again. Download a backup first.
- **Stop or reset forwarding** (Settings → Ingestion) explains how to remove the Gmail filter and how to rotate `INGEST_HMAC_SECRET` so old relays are refused.

## Deploying (all free tiers)

1. **Neon**: create a project, copy the pooled connection string into `DATABASE_URL`. Run `pnpm db:migrate` and `pnpm db:seed` against it.
2. **Google OAuth**: Google Cloud console → APIs & Services → Credentials → OAuth client (Web). Redirect URI `https://<app>/api/auth/callback/google`. Scopes: only `openid email profile`. Put the ID and secret in `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
3. **Vercel**: import the repo, set every variable from `.env.example`, deploy. `vercel.json` schedules the weekly retention purge.
4. **Alerts Gmail**: create a new Gmail account used only for bank alerts. In it, open script.google.com, paste `Code.gs`, set the script properties `WEBHOOK_URL` and `HMAC_SECRET`, and run `setup()` once.
5. **Your Gmail**: Settings → Forwarding → add the alerts Gmail. The confirmation code shows up in PocketLedger under Settings → Ingestion within a minute. Then create the filter `from:canarabank@canarabank.com` → Forward to the alerts Gmail.
6. **First sign-in**: set the PIN, then in Settings set the tracking start date (default 1 Jan 2027), starting cash (default ₹0) and your account's last 3 digits.
7. Make a ₹1–₹10 UPI payment and check it appears (spec 12.3 step 8). Install the PWA from the browser menu.

## Project layout

```
src/app/(app)/        signed-in screens and server actions
src/app/api/          ingest webhook, retention cron, Auth.js
src/db/               Drizzle schema, client (Neon or PGlite), seed
src/lib/ingest/       MIME parsing, normalization, templates, parser, ingestion service, EmailSource
src/lib/rules/        deterministic rules engine (specificity → priority → age)
integrations/         mail relays (Apps Script, Cloudflare Worker)
tests/                Vitest suites and email fixtures
drizzle/              SQL migrations (forward-only)
```

## Security notes

- Google sign-in with an email allow-list (`AUTH_ALLOWED_EMAILS`); 30-day rolling session in an HTTP-only cookie.
- The PIN is a device-side lock: PBKDF2-SHA256 (310k iterations) via WebCrypto, stored only in the browser. Five wrong tries wipe it and force a fresh Google sign-in.
- Cleaned email copies are AES-256-GCM encrypted with `APP_ENCRYPTION_KEY`. Amounts, dates and payee names are stored readable so totals and rules work.
- Logs from the webhook carry only the outcome, never amounts, payees or bodies.
- Every page (except `/login`) checks the session in `src/proxy.ts`; unauthenticated API calls get `401`, pages redirect to sign-in and return to where you were.
- Strict Content Security Policy (`src/lib/csp.ts`): scripts run only with a per-request nonce (`'strict-dynamic'`), no framing, no plugins, forms post only to the app or Google sign-in. Plus HSTS, `nosniff`, `X-Frame-Options: DENY`, a tight `Permissions-Policy` and no `X-Powered-By`.
- The webhook checks an HMAC signature, a 5-minute timestamp window and the Message-ID (replays are no-ops), and is rate limited.
- Statement PDFs and their passwords never leave the browser; backup passphrases neither.
- Turn on 2-step verification for the Google, Vercel and Neon accounts.

## Quality checks

- `pnpm test` runs the Vitest suites (parsers, rules, cash, claims, statement audit, backup, CSP, and a 2,000-line reconciliation speed check against the 30-second target in spec 11).
- Every screen was checked with axe-core against WCAG 2.1 A and AA in light and dark themes; colour is never the only signal (amounts carry a sign, badges carry words).
- Lists load 50 rows at a time (up to 500 per page) instead of rendering thousands at once.
