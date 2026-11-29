# BusinessIQ

Bookkeeping, live business dashboard and AI assistant for small and growing businesses.
Record sales, payments, expenses and purchases; BusinessIQ keeps double-entry books,
updates the dashboard instantly, warns before stock runs out, and answers questions
about the business in plain language.

**Start here → [SETUP_GUIDE.md](SETUP_GUIDE.md)** (Supabase, Google sign-in, email, SMS, AI key, deployment, Stripe).

## What's inside

| Area | Highlights |
|---|---|
| Sign-in & security | Email + password (confirmed), Google, email sign-in links, SMS phone verification, authenticator-app 2FA enforced by the API, sign-out everywhere, rate limits, audit log |
| Products | Import Excel / CSV / pasted rows (streams millions of rows in batches, upserts by barcode or SKU, books opening stock), USB/Bluetooth/camera barcode scanning, manual entry |
| Bookkeeping | POS sales, customer & supplier payments, expenses, purchases, stock counts — each posts balanced journal entries |
| Dashboard | Ledger-backed revenue, gross & net profit, cash, receivables, payables, stock value; trends vs previous period; refreshes on every transaction and every 30 s |
| Data science | 14-day revenue forecast with backtested model selection and 80% range, anomaly days, stock cover and suggested reorder quantities, plain-language insights |
| AI assistant | Claude with read-only, permission-checked tools over the active business only; daily fair-use limit |
| Reports | Income statement and balance sheet from posted journals |
| SaaS | Multi-business, team roles and invitations, free early-access mode, Stripe checkout/portal/webhooks ready to switch on |

## Layout

```
apps/backend    FastAPI + SQLAlchemy + Alembic (PostgreSQL / Supabase)
apps/frontend   Expo (React Native + web) app
apps/legacy-web Earlier Vite web app, kept for reference
docs/           Architecture, security model, API design, roadmap, status
supabase/       Local Supabase CLI configuration
```

## Quick checks

```bash
cd apps/backend && python -m pytest tests
cd apps/frontend && npm run typecheck && npm run build:web
```
