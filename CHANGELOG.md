# Changelog

Every fix and change to PocketLedger, newest first. Each entry links its pull request.

## 2026-12-19

### Full payee names (PR 8)
- Canara's alerts cut long names short (for example "LAKSHMI NAI"). On a transaction, type the receiver's or sender's full name once; it is saved on that payee and shows on every transaction with them, past and future. The alert's own wording is kept and shown under the title.
- Transaction lists no longer cut names off with "…"; long names wrap onto a second line.
- Search also finds transactions by the saved full name.

### Fast tab switching (PR 7)
- App functions now run in Singapore (sin1), next to the Neon database, instead of Washington (iad1). One query went from ~225 ms to ~2 ms.
- The Needs-attention checks run in parallel and are shared between the layout and the page.
- Database pool raised from 3 to 12 connections.
- A loading skeleton shows the moment a tab is tapped.
- Before: Home took 6.1 s typically, up to 17 s.
