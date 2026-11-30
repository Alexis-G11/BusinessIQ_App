# Pilot audit (30 Nov 2026)

Done before giving the Vercel link to one or two real shops for a pilot of several months on free hosting. Covers business separation, packages, production settings and many people at once.

## Summary

| Area | Result | Fixed in this update |
|---|---|---|
| One business reaching another's data through the API | Safe: 27 attempts refused for the right reason | New permanent test |
| One business reaching another's data through Supabase's own table API | Safe: row security on every table, rules require membership | — |
| Staff editing their own shop's books directly from the browser, skipping role checks | **Was possible** | Browser roles lose all table access (migration `b3d5f7a9c1e2`) |
| Team menu item | **Opened a broken leftover page** | Points to Settings → Team |
| Backend packages | 6 known holes in `cryptography` 48.0.1 | Updated to 50.0.0; scan clean |
| Frontend packages | 17 warnings | 11 fixed; 6 left (see below) |
| Keys or passwords in the code | None found | — |
| Production mode if `ENVIRONMENT` is not set on Render | **Ran as development** (API explorer public, debug logs) | Production by default on Render and Cloud Run |
| 100 people at once | **3% errors, 30 s waits** | 0 errors after fix |
| Stock and accounts under simultaneous sales | Exact | — |

## Business separation

Test: `tests/integration/test_tenant_isolation_db.py`. Two real businesses on a real database. Shop A creates a product, category, customer, supplier, sale, payment, purchase, expense, daily totals and has a team member. Shop B's owner then tries, with A's IDs:

- every address that takes an ID: read, change, delete (17 attempts);
- every form that names another record: a sale with A's product or customer, a payment to A's customer or supplier, a purchase with A's product or supplier, a stock count of A's product, an expense in A's category, an expense category on A's account (10 attempts);
- A's business header while signed in as B (3 attempts), and B's lists (3 checks).

Every attempt is refused with "not found", "not valid for this business" or "You do not belong to this business", and A's records are unchanged. The test also fails if a refusal happened only because the request was badly formed, so it really tests separation.

### Supabase's table API

Supabase publishes the database tables through its own web API, reachable with the public key in the web app. Row security is on for every business table and every rule requires an active membership of that business (`businessiq_has_feature_access` checks `auth.uid()`), so no shop could reach another shop this way.

But the rules allowed every action, so any member could change their own shop's records directly, skipping the API's role checks (an employee deleting sales, for example). The web app never uses this route: it signs in with Supabase and does everything else through the API. Migration `b3d5f7a9c1e2` removes all table privileges from the browser roles (`anon`, `authenticated`), for current and future tables. The API connects as the database owner and is not affected. Row security stays as a second lock.

## Packages

- **Backend:** `pip-audit` found 6 advisories in `cryptography` 48.0.1 (used for sign-in tokens). Updated to 50.0.0. Re-scan: no known vulnerabilities in 80 packages.
- **Frontend:** `npm audit` (runtime packages) found 17. `npm audit fix` fixed 11 without breaking changes; the app builds and all 43 screens pass the layout check. The 6 left come from Expo and need the next major Expo version. The two "high" ones there (`decode-uri-component`, `query-string`) can at worst freeze one person's own browser tab on a deliberately malformed link; the rest are build tools that never reach the browser. Plan the Expo upgrade after the pilot.

## Production settings

- Errors return "Internal server error" with no internals; the detail is logged.
- CORS allows only the listed sites; tokens go in a header, not cookies.
- Sign-up and code-sending endpoints are rate limited per IP; the assistant has a usage table.
- Security headers on every response; HTTPS-only header in production.
- **Fixed:** if `ENVIRONMENT` was not set on Render, the API ran in development mode, publishing its interactive API explorer and logging in debug detail. It now defaults to production whenever it runs on Render (`RENDER`) or Cloud Run (`K_SERVICE`); setting `ENVIRONMENT` still wins.

## 100 people at once

Setup: 20 shops with 5 staff each, 60 products per shop. The API runs as on Render (2 worker processes) but squeezed onto **one CPU core**, with the database on the same machine. Each person loops through dashboard (25%), products (20%), sales list (15%), recording a sale (25%), data check (8%) and stock alerts (7%).

**Before the fix**, about one action per second each: 2,506 requests, **71 errors (3%)**, some waits of 30–60 s. Cause: one dashboard opened up to 7 database connections at once (6 parallel queries plus 1 held for the whole request), each worker has 15, so two or three dashboards at the same moment emptied the pool and everyone else timed out.

**Fix:** the dashboard's parallel queries share a cap per worker (pool size minus 5, so normal requests always have connections), and the dashboard hands its own connection back while they run. Pool size is now set by `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` (defaults 10 and 5).

| Load | Requests | Errors | Dashboard median / p95 | Record sale median / p95 | Lists median / p95 |
|---|---|---|---|---|---|
| ~1 action/s each, 60 s | 3,387 | 0 | 1.8 s / 3.2 s | 0.6 s / 1.0 s | 0.2 s / 0.5 s |
| ~3 actions/s each, 45 s | 2,573 | 0 | 4.5 s / 6.9 s | 0.6 s / 1.1 s | 0.2 s / 0.5 s |

At the limit (about 55 requests a second on one core) it slows down rather than failing. After both runs, all 1,200 products had exactly their starting stock minus what was sold (2,023 units), and all 3,223 accounting entries balanced.

### What this means for hosting

- **Render free** has 0.1 CPU, a tenth of this test. Expect roughly a tenth of the capacity: fine for one or two pilot shops with a few staff each, slow if many people open the dashboard at once. It also sleeps after about 15 minutes idle, so the first visit takes up to a minute.
- **For 100 people at once:** one CPU core with the database in the same region handles it (above). On Render that is the Standard plan (1 CPU), or two Starter instances; on Cloud Run, 1 vCPU with at least one instance kept warm.
- **Database:** Supabase's free plan pauses after a week without activity and has no automatic backups. Daily use avoids the pause; download each shop's data weekly (Settings → Your data) until the paid plan.
- Put the API and the database in the same region: each request makes several trips to the database.

## Still to do before paying customers

1. Undo a sale, expense or purchase (only daily totals can be deleted today).
2. Enter debts from before the start day.
3. Upgrade Expo to the next major version (clears the last 6 package warnings).
4. Paid database plan with backups; error monitoring.
5. Payments: Stripe does not accept businesses registered in Rwanda; choose another provider or country.
