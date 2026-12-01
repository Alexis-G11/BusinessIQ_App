# BusinessIQ Changelog

## 2026-12-01 — Plans: Starter $5, Growth $12, Pro $19

- **Three plans** (`apps/backend/app/plans.py`, the one place to change prices, features and limits):
  - **Starter, $5/month** (2 people, one currency): Sales & POS and daily totals, products and inventory, expenses, Today and Dashboard with the 14-day forecast, profit and loss, setup guide and data check.
  - **Growth, $12/month** (5 people, 2 extra currencies): adds POS upload, purchases and suppliers, customers, credit sales, invoices and payments, receivables and payables, stock alerts, Business Health, balance sheet and cash flow, extra currencies.
  - **Pro, $19/month** (15 people, 5 extra currencies): adds Analytics, the AI Assistant, the team activity log, and WhatsApp voice-note bookkeeping (coming soon).
- **Who gets what:** while billing is off (the pilot) every business has everything; during a free trial, everything; once paid, the features of its plan. The API enforces it (402 with the plan to buy), not just the menu.
- **In the app:** locked menu items show a lock; opening one shows what it is, which plan includes it and what that plan adds, with **See plans**. The Plan page shows the three plans side by side and how to pay by mobile money (WhatsApp button if `EXPO_PUBLIC_SUPPORT_WHATSAPP` is set on Vercel). On Starter, the sales screen hides the customer/credit section instead of failing.
- **Switching a shop's plan:** Owner -> Pilot monitor shows each shop's plan with Starter / Growth / Pro buttons, which set the plan and mark it paid (recorded in the shop's activity log). Database upgrade `d4a7c2e9f1b3` adds `organizations.plan`; businesses already paying are put on Pro.
- Tests: `tests/test_plans.py`, `tests/integration/test_plans_db.py`.

## 2026-12-01 — Assistant rides out Gemini's "high demand" errors

- Google returns 503 UNAVAILABLE ("This model is currently experiencing high demand") during spikes. The assistant now treats that, and other temporary server errors, like a rate limit: it retries the same model once after 1.5 s, then the lighter fallback model, then other Flash models the key can use. Only if all are busy does the owner see "busy, try again in a minute".

## 2026-12-01 — Assistant: clearer Gemini failures, automatic model choice

- "Could not reach the AI service" hid the real reason. Now: the key is cleaned of stray spaces and quotes; if a model name isn't available to the key (Google renames and retires models often), the assistant asks Google which Flash models the key can use and picks the newest stable one; a refused key gives its own message ("Google refused its key"); Google's exact reason is logged and recorded in the Pilot monitor.
- Tests: refused key, renamed models, rate limits, Google's error reasons.

## 2026-11-30 — Pilot monitor

- **Pilot monitor** (menu → Owner → Pilot monitor, only for emails in `PLATFORM_ADMIN_EMAILS`): every shop with its status (active today, quiet, inactive, not started), last activity, staff, products, records this week, days with sales, what its records still need (from the data check), assistant use, problems this week and problem reports waiting; plus the 50 most recent problems.
- **Problems are recorded automatically** (`app_problems`, migration `c8e1a4f6b2d9`): server crashes, AI failures, and from the web app: screen crashes, requests that fail or can't reach the server, and requests slower than 15 s (except AI answers and uploads). Repeats count on one row per day. Messages are scrubbed of emails, amounts, phone numbers, tokens, passwords and database values; form contents are never sent.
- A crashed page now shows "This page stopped working… Try again" instead of a blank screen, and reports itself.
- Tests: `tests/test_monitor_scrub.py`, `tests/integration/test_pilot_monitor_db.py`.

## 2026-11-30 — Database upgrades work from IPv4-only hosts

- Render can't reach Supabase's direct database address (`db.<project>.supabase.co`), which is IPv6-only, so the start-up upgrade failed with "Network is unreachable" and the deploy stopped. Upgrades now try the direct address, then the pooler from `DATABASE_URL` in session mode (port 5432, IPv4), then the pooler as the app uses it, each with a 10-second timeout, and log which address they used (never the password).

## 2026-11-30 — Assistant on Google Gemini

- The assistant can run on **Google Gemini** (free tier) as well as Claude. Set `GEMINI_API_KEY` on the server and it is used automatically; `AI_PROVIDER` (`auto` | `gemini` | `anthropic`) forces a choice. Default model `gemini-flash-latest` (follows Google's newest Flash model), falling back to `gemini-flash-lite-latest` when the free limit is hit; both can be changed with `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL`.
- Same rules on both: read-only tools scoped to the active business, figures only from the tools, per-user daily message limit. Gemini is called over its REST API (`app/services/ai_gemini.py`), no extra library.
- The assistant may now also give general business advice (pricing, stock, marketing, cash flow), saying when advice is general rather than from the shop's records.
- Tests: `tests/test_ai_gemini.py` (simulated Gemini: tool call, thought signatures, fallback, rate limit) and `tests/integration/test_assistant_gemini_db.py` (chat endpoint on a real database).

## 2026-11-30 — Pilot audit fixes

Full report: `docs/PILOT_AUDIT.md`.

- **Business separation test** (`tests/integration/test_tenant_isolation_db.py`): a second business tries 33 ways to read, change or use the first business's records; all are refused.
- **Browser table access closed** (migration `b3d5f7a9c1e2`): staff could edit their own shop's records directly through Supabase's table API, skipping role checks. The browser roles now have no table access; the app only uses the API.
- **100 people at once without errors:** the dashboard no longer empties the database connection pool (shared cap on its parallel queries, and its idle connection is returned). Before: 3% errors and 30 s waits; after: none. Pool size can be set with `DB_POOL_SIZE` / `DB_MAX_OVERFLOW`.
- **Production by default on Render and Cloud Run**, so a missing `ENVIRONMENT` setting can't publish the API explorer or debug logs.
- **Team menu** opens the working team page (Settings → Team); the old page redirects there.
- **Packages:** `cryptography` 50.0.0 (6 advisories fixed); 11 of 17 frontend advisories fixed.

## 2026-11-30 — Setup guide and data check

- **Setup guide** (menu: Setup guide; also linked from Help): a step-by-step manual for an owner setting up alone. It covers what to have ready, adding products (units and cost per unit), counting opening stock, money owed, the daily, weekly and monthly routine, what to do without internet, how to fix mistakes, and when each number becomes reliable.
- **Data check** (`GET /api/v1/analytics/data-check`, `app/services/data_check.py`): looks at the shop's own records and lists what to fix, naming the products and days: no products, products with no cost price, products selling below cost, stock below zero, no stock count in the last 35 days, no sales recorded on recent open days, usual trading days with nothing recorded. It also shows what the numbers can do so far: forecast after 14 days of sales, unusual-day warnings after about 4 weeks, payday patterns after about 2 months. The check never changes data.
- **Dashboard notice** when the records have something to fix, linking to the guide.
- **Edit a product:** tap a product in Products & Services to change its name, cost and selling price, unit, low-stock level, SKU and barcode, or stop selling it. Shows profit per unit and warns when the price is below cost or the cost price is missing.
- Tests: `tests/test_data_check.py`, `tests/integration/test_data_check_db.py`.

## 2026-11-30 — Every screen fits every phone

- **iPhone fixes for the whole site:** text fields use 16 px type on screens up to 1024 px, so iPhone Safari no longer zooms in when you tap a field and leaves the page cut off at the side; the page can never scroll sideways; the viewport is set to the device width (`lib/mobileWeb.ts`).
- **Lists become cards on phones:** a shared `Table` component (`components/ui/Table.tsx`) shows each row as a card under 760 px: name and amount on the first line, number, date and status on the second. Sales, invoices, receivables and products use it.
- **Figures are never cut off:** large amounts shrink to fit instead of ending in "…" (`fitFontSize`); money totals on receivables, payables, purchases and inventory take a full row each on phones; dashboard filters, panel headers and summary cards wrap.
- **Charts:** on phones the revenue chart uses the full width and puts its key above the plot.
- **Forms:** the phone-number field, import template buttons and daily-totals rows fit narrow screens; product names in alerts and the dashboard use two lines before shortening.
- Checked on all 41 screens at 320, 375, 390, 414, 430, 768 and 1280 px wide: no cut-off figures, nothing off-screen, no overlaps.

## 2026-11-30 — Purchases with new products, money written the currency's way

- **Inventory:** card rows up to 900 px wide (phones and tablets); on wide screens "Count stock" is a button in its own column, so stock, value and status no longer run into each other.
- **New purchase:** each line searches your products (name, SKU or barcode) instead of showing every product as a chip; "Add "…" as a new product" creates it inline (name, unit, selling price) and the purchase brings in its stock, with the unit cost as its cost price.
- **Money everywhere:** amount fields add thousands separators as you type and, when you leave them, write the amount the currency's usual way: RWF 1,500, USD 1,500.00. Sale discount and payment fields, purchase unit cost and amount paid now use the money field; dashboard insights and the assistant follow the same rule.

## 2026-11-30 — Phone and tablet layouts, analytics engine audit

- **Phones and tablets:** page headers wrap their buttons under the title; Inventory shows two-line rows with a "Count stock" button, a search box and 50 products at a time (problems first) instead of thousands at once; Stock alerts become cards with four figures; the new sale screen puts the cart under the products on narrow screens; KPI values stay on one line; the dashboard's product performance and money-by-currency panels have phone layouts. Shared `useLayout()` hook (phone < 640 px, tablet < 1024 px).
- **Analytics engine rebuilt after a stress test on ten kinds of shop** (`docs/ENGINE_AUDIT.md`, `apps/backend/app/services/forecasting.py`):
  - forecasts use complete days only (today's half-recorded sales no longer pull them down) and start tomorrow;
  - closed weekdays are forecast as zero and kept out of the model; zeros on normal trading days are treated as probable missed uploads and reported ("No sales recorded on …");
  - salary-day (month-end) peaks are learned when they repeat;
  - four methods backtested over three rolling weeks, best one used; 80% ranges from the backtest errors (77–84% coverage in the stress test, was up to 96%);
  - unusual days judged against the same weekday, time of month and recent level, with the expected value in the message; routine big days (wholesale) no longer alerted.
  - Stock warnings use the faster of the 7-day and 30-day sales pace (recall 88% → 97% at the same precision).
- Tests: 9 new engine regression tests; currency test uses the shop's own date.

## 2026-11-29 — Working alongside any POS

- **Upload sales** (`POST /api/v1/sales/import`, Sales → Upload sales): a till/POS sales report in any layout (Excel, CSV or pasted). Columns matched automatically (title rows skipped, TOTAL lines ignored), lines grouped into receipts, products matched by barcode → SKU → exact name, stock reduced, payments by method, one balanced journal entry per day. Each receipt is recorded once (`pos:` idempotency key), so re-uploading a report never double-counts. Receipts with an unknown product are skipped whole and listed. Weighed items are recorded at the amount charged; refunds are not imported yet.
- **Daily totals** (`/api/v1/bookkeeping/daily-totals`, Sales → Daily totals): end-of-day figures by payment method; one per day per till; deleting posts an exact reversing entry.
- **Stock count** (`/api/v1/bookkeeping/stock-count`): value counted at cost; cost of goods sold = book inventory − count, posted to the ledger. Warns when item-level sales would be counted twice.
- **Scanning:** an unknown barcode at the point of sale opens a quick-add box and goes straight into the sale; scanning a product you already have on the barcode screen offers "receive a delivery" (recorded as a purchase).
- **Money fields:** always two decimals with thousands separators and the currency code inside the field; amounts with cents are flagged for currencies without cents.
- **Speed and reliability:** permission lookup in one query, concurrent read-only dashboard queries, statement caching on the session pooler, idle-only connection checks, client read cache; decimal commas read correctly; honest import results.

## 2026-11-29 — Control-panel dashboard and data reliability

- **Dashboard layout:** header with Last refreshed time and global filters (date range incl. this month / last month / year to date, category, show by day/week/month); four KPI cards (revenue, gross profit, net profit, cash and bank) with delta badges and sparklines; 60/40 trend + ranking zone (revenue vs costs with direct labels and a 14-day forecast band; top categories/products, click a category to filter); supporting zone with a product performance matrix (data bars, margin, stock and days of cover), expense breakdown and a business-health card. Fits a desktop screen without scrolling; 2×2 KPI grid on phones. Canvas `#F4F6F9`, hairline `#E2E8F0`, one brand colour for data, status colours for alerts only.
- **Dashboard API:** `from`/`to`, `period`, `category_id`, `granularity`; `trend`, `sparklines`, `category_breakdown`, `data_quality`; product matrix fields; discount-allocated line revenue so category and product figures add up exactly to ledger revenue (largest-remainder rounding); 20 s statement timeout; ranges capped at two years.
- **Reliability:** forecast input is cleaned (non-finite/negative values, one-off spikes capped per weekday) without altering reported figures; insights flag products without cost prices and products priced below cost; import text is Unicode-normalised with invisible characters, extra spaces and Excel's leading apostrophe removed; barcodes lose spaces and dashes.
- **Import template:** column guide on the import screen and downloadable Excel and CSV templates (`/templates/businessiq-products-template.xlsx`).
- **Verified at scale:** 3,742-product supermarket imported in about 1 s; 7,534 sales over 60 days (p95 36 ms per sale); dashboard 210–410 ms; 16 accuracy checks against the income statement, balance sheet and raw SQL all pass to the cent.

## 2026-11-28 — SaaS launch build

- **Access:** `BILLING_ENABLED=false` gives every verified business full free access (early access). `REQUIRE_PHONE_VERIFICATION` can be switched off until SMS is configured. Configurable `TRIAL_DAYS`. Public `/api/v1/config`.
- **Authentication:** Google OAuth with first-sign-in onboarding (`POST /auth/onboard`), passwordless email links, authenticator-app MFA with API-side aal2 enforcement (`users.mfa_enabled`, `POST /auth/mfa/sync`), 10-character password policy with common-password block, sign-out everywhere, password change. Per-IP rate limits on unauthenticated auth endpoints and security headers on every response.
- **Product import:** `POST /products/import` (≤2,000 rows per batch, idempotent per batch, upsert by barcode then SKU, categories created on demand, opening stock posted as Inventory / Owner Capital). App importer streams CSV in 1 MB chunks, reads .xlsx, accepts pasted spreadsheet rows, auto-matches columns and reports problem rows. `GET /products/lookup` and `/products/count`; POS and product list search on the server.
- **Live dashboard:** `GET /analytics/dashboard` built from posted journals and operational records (period comparison, cash/bank, receivables aging, top products, payment methods, expense breakdown, inventory). App refreshes on every write and polls every 30 s.
- **Data science:** forecast with backtest-based selection among damped Holt + weekday pattern, same-weekday average and same-day-last-week; 80% ranges; MAD anomaly days; stock cover and suggested reorder quantities; plain-language insights. `GET /analytics/alerts` and a Stock alerts page with a top-bar count.
- **AI assistant:** `POST /assistant/chat` uses Claude with six read-only, permission-checked tools scoped to the active business; per-user daily quota (`assistant_usage`).
- **Billing:** Stripe checkout, customer portal and idempotent webhook (`stripe_events`), inactive until billing is enabled.
- **Data model:** migration `1a5c7e9b3d42` widens money/quantity columns to BIGINT, adds unique SKU/barcode per business, trigram product search and dashboard indexes.
- **Design:** green / white / black palette; new sign-in and sign-up with a live product preview and description.
- **Verification:** all 21 migrations applied, downgraded and re-applied on PostgreSQL 16; 89 unit tests and an end-to-end API flow pass; Expo typecheck and web export pass; screens reviewed in Chrome at desktop and phone widths. CI now migrates a real PostgreSQL and runs the end-to-end flow.

## 2026-11-07 — Business settings and audit history

- Added owner/admin settings read/update APIs and an Expo Business Profile page for business identity, contacts, timezone, tax identifier and fiscal-year start. Currency and country remain read-only until safe transaction conversion is designed.
- Added a tenant-scoped audit-event table, RLS entitlement guard, immutable database trigger, `audit.view` API and Business Activity page. The initial event coverage includes business creation, settings updates and invitation/membership lifecycle actions; details store changed field names rather than contact values.
- Added route/schema and audit feed permission contract tests. Backend runtime and database verification remain outstanding in this environment.
- Extended same-transaction audit coverage to sales, purchases, expenses, supplier payments, and inventory adjustments. Audit details contain transaction totals/counts and adjustment reason, not customer/supplier contact data or user notes.

## 2026-11-07 — Currency-aware amount entry and display

- Removed hard-coded two-decimal defaults from purchase amount entry and product cost selection. Purchase and invoice totals and POS amount placeholders now reflect the selected organization's currency exponent; product, expense, and payment input placeholders do likewise.
- Currency formatting fallbacks retain the currency code and fraction precision rather than silently rendering dollar amounts.
- Verified with the selected backend money/report/invitation unit tests and Expo TypeScript. Full transaction-currency and FX support remains outstanding.

## 2026-11-07 — USB and Bluetooth HID barcode input

- Added keyboard-wedge input to product creation and the sales cart. Standard USB and OS-paired Bluetooth HID readers can enter alphanumeric barcodes and finish a scan with Enter; POS scans add a matching active product and repeated scans increment quantity, without a vendor SDK or network permission.
- Camera and manual entry remain available. ESP32 Wi-Fi hardware is not implemented; its device identity, authentication, tenant binding, TLS and retry protocol need a separate design.
- Expo TypeScript validation passed. Physical scanner and POS interaction testing remains outstanding.

## 2026-11-07 — Managed membership lifecycle

- Added soft-revocation fields to business membership and a tenant-scoped event table for created, role-changed, revoked, and reinstated events. A database trigger makes event rows immutable. Existing memberships remain active by default; no rows are deleted or rewritten by the migration.
- Added authorized active-member listing, non-privileged role changes, and removal. Business owners and an acting administrator cannot be removed through this flow. Removed users are excluded from business selection and API organization context.
- Invitation acceptance now reactivates a previously removed membership and updates its role while preserving the membership identifier and lifecycle events.
- Added six database-free membership route contract tests. They require the CI backend runtime; migration and database behavior remain unverified locally.

## 2026-11-07 — Business member invitations

- Added an additive invitation table and tenant-scoped create/list/revoke/accept endpoints. Invitation tokens are high entropy, expire after seven days, are bound to the invited email, and are stored only as SHA-256 digests. Acceptance requires a phone-verified authenticated account.
- Added an Expo Team and invitations screen. The token is displayed once for manual sharing; automated delivery is unavailable because no email provider is configured.
- Added pure token, expiry, and role-allowlist tests. Runtime API/database verification and full member lifecycle management remain outstanding; see `DEVELOPMENT_STATUS.md` and `REQUIREMENTS_TRACEABILITY.md`.

## 2026-11-07 — Rwanda launch defaults

- Signup and additional-business onboarding now default new organizations to RW, RWF, and `Africa/Kigali`, matching the approved initial launch configuration. Explicit supported locales remain selectable for additional businesses.
- Existing organizations are unchanged. No migration or historical data rewrite was needed.
- Added schema-default tests for signup, additional-business creation, and explicit locale overrides.

## 2026-11-07 — Journal-backed balance sheet

- Added `GET /api/v1/reports/balance-sheet?as_of=...`, protected by `reports.view` and organization membership. It derives balances from posted journals, includes current earnings in equity, and returns the accounting-equation difference and balance flag.
- Added balance-sheet rendering to Expo Reports. A non-zero difference is surfaced for investigation rather than hidden.
- Added arithmetic tests and fake-session API contract coverage. Cash-flow statements, database-backed tests, current/non-current presentation, and jurisdiction-specific accounting review remain outstanding.

## 2026-11-07 — Journal-backed income statement

- Added `GET /api/v1/reports/income-statement`, requiring the existing `reports.view` permission and an authorized organization context. It aggregates posted journal lines in a required date range and reports net revenue, COGS, gross profit, expenses, other income/expense, and net income using Decimal arithmetic.
- The Expo Reports screen now uses the backend statement, states its period/currency/accrual basis/source, and no longer presents revenue minus expenses as net profit or as cash flow.
- Balance sheet, classified cash flow, reconciliation, report export, and report integration tests remain outstanding.

## 2026-11-07 — Currency precision enforcement bridge

- Added organization currency precision and an additive migration that preserves existing organizations at their historical two-decimal interpretation.
- New organization setup derives precision from its selected supported currency. Sales, product prices, purchases, expenses, and payments reject values smaller than the currency unit; sale tax rounds half-up to that precision.
- Expo money input and formatting now follow the selected business precision.
- Operational values remain encoded as hundredths for compatibility. Per-transaction currency codes, FX snapshots, and a complete SRS-aligned monetary schema remain future work; the migration was not applied to a database.

## 2026-11-07 — Development foundation started

- Created the owner-requested `codex/businessiq-development` branch from the clean repository `main` commit; `main` was not modified.
- Added architecture and currency decision records, implementation roadmap, initial SRS traceability, security/database/API/test/deployment/integration documents, and development status.
- Added a backend `.env.example` containing placeholders only.
- Replaced the unused `python-jose` requirement with direct `PyJWT[crypto]` declaration to match `app/auth.py` imports.
- Added pure unit tests for current two-decimal money conversion and sale calculation behavior, plus initial backend and frontend CI jobs.
- Verification results and limitations are recorded in `DEVELOPMENT_STATUS.md`; no database or external provider was contacted.

## 2026-11-07 — Frontend verification and dependency hardening

- Fixed Expo inventory screens to use existing design tokens and corrected billing UI types.
- Removed fabricated subscription plan/status values from the client summary; plan is now nullable where the API does not return it, and status is derived from `/auth/me`.
- Updated the Expo lockfile's vulnerable transitive `shell-quote` and `ws` versions while keeping major-version compatibility.
- Updated the preserved legacy web app's Vite patch version to 6.4.5.
- Expo TypeScript check and web export passed; legacy typecheck and production build passed. Expo dependency audit still reports 27 noncritical findings (9 high, 17 moderate, 1 low). See `DEVELOPMENT_STATUS.md`.

## 2026-11-07 — Trial entitlement enforcement

- New organizations now remain pending until phone verification; phone numbers are stored as pending contact data and the seven-day trial starts only after Supabase confirms the phone.
- Account setup now routes users with an unverified phone to the existing verification flow.
- Backend business permission dependencies require phone verification and an active subscription or unexpired trial. The owner role does not bypass subscription entitlement.
- Updated signup copy to describe phone verification and the trial accurately.
- Added five deterministic entitlement tests. The complete pure backend suite passes (11 tests); API/database integration and email verification remain outstanding.

## 2026-11-07 — Multi-business workflow increment

- Added authenticated organization creation and membership listing; creation seeds the owner role, default chart of accounts, an independent seven-day trial, and a per-business trial decision record.
- Added additive migration `c92fa24d7e10` for trial start/decision persistence with an existing-trial backfill; no migration was applied.
- Connected the existing Expo business picker and onboarding form to these organization APIs, and added identity profile endpoints that work without a selected business.
- Removed direct profile phone mutation so a user cannot replace their verified phone without a verification flow.
- Frontend typecheck and web export passed; 12 pure backend unit tests passed. The database migration and backend route transactions still require isolated PostgreSQL integration tests; trial-abuse detection and fiscal-year selection are incomplete.

## 2026-11-07 — Email verification and expense API integration

- Replaced the Supabase administrative email-confirmation bypass with public signup and confirmation/resend requests to the configured callback. The backend rejects a signup that unexpectedly returns a session and independently verifies the confirmed-email timestamp during account setup.
- Connected Expo expense listing/creation to the organization-scoped FastAPI endpoints, mapped expense categories and payment methods, preserved notes, and supplied idempotency keys.
- Added additive migration `a84d6c21f903` for nullable backend expense notes; source graph has one head. The migration and expense/accounting flow remain untested against PostgreSQL/Supabase.
- Corrected the backend CI working directory so the test runner can resolve the `app` package, and added pure coverage for expense journal arithmetic and payment validation.
- Expo TypeScript compiler check passed with zero diagnostics; Python AST and migration graph checks passed. Backend tests and runtime authentication/expense checks were unavailable in this host environment.

## Customer feedback and reviews
- Customers can rate BusinessIQ (1–5 stars), report a problem or suggest an idea from **Rate BusinessIQ** in the menu, or from a small card on the dashboard (shown once an account is a week old; "Not now" hides it for 30 days).
- A review appears on the public page `/reviews` only when the customer ticked the consent box **and** the owner pressed "Show on website". The public average counts every rating, not only the published ones.
- The owner (emails in `PLATFORM_ADMIN_EMAILS`) sees all feedback at `/admin-feedback`, can publish or hide it, and can download everything as JSON for sentiment analysis (customer emails are left out of the file).
- New table `platform_feedback` (migration `e3f8a1c27b54`).

## Load test: one supermarket, one year
- 43,756 receipts / 155,962 lines imported in about a minute (database nearby); every page stays under a second, the API uses about 130 MB. Details and hosting advice: `docs/LOAD_TEST.md`.

## Refunds in sales upload
- Lines with a minus quantity or amount, or marked refund / return in a "Sale or refund" column, are recorded as refunds: goods back in stock, money back out of the till or MoMo, revenue and cost of goods reduced (one balanced journal entry per day). An exchange receipt becomes one sale and one refund. Uploading the same file again adds nothing.
- The upload screen counts sales and refunds in the file before you confirm, and reports refunds recorded afterwards.
- Dashboard, top products, categories, stock alerts and the AI assistant count refunds with a minus sign.

## Your data (Settings)
- Owners can download everything as one zip of CSV files (products, sales and refunds, customers, suppliers, purchases, expenses, payments, stock movements, chart of accounts, journal).
- Owners can delete a business: type its name and the password; a banner shows the date for 7 days and "Keep it" cancels. After that, every record is removed; the locked audit history stays against an anonymous "Deleted business" with no name, contact details or tax number.
- New columns on `organizations` (migration `f6b2d93a1e07`).

## Two (or more) currencies
- Settings › Currencies: add the other currencies a business trades in (up to 5) with the owner's own rate, written either way round ("1 USD = 190 LRD"). The books and reports stay in the main currency.
- Products can be priced in any of the business's currencies (cost stays in the main currency). The product import has a "currency of the prices" choice.
- Sales: the receipt can be written in any currency; customers can pay in either, or split across currencies and methods. Each payment keeps the amount handed over and the rate used.
- Expenses, purchases (supplier bills), customer and supplier payments, and daily totals can each be in another currency, converted at the rate of their day.
- Sales upload: a Currency column per line (USD, LRD, L$, $…), or one currency for the whole file. A receipt must be in one currency.
- Dashboard "Money by currency": cash and MoMo/bank held in each currency, and what it is worth in the main currency today.
- Changing a rate revalues the money held in that currency and books the difference to "Exchange gains and losses" (account 7100), so the balance sheet and cash flow stay exact.
- New tables `business_currencies`, `exchange_rates`, `currency_movements`; currency columns on products, sales, payments, expenses, purchases (migration `a9c4e1f7d2b8`).
