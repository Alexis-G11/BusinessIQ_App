# MedVision AI — setup guide

This is everything you need to connect yourself: Supabase (database, auth, email,
storage), the Anthropic key for the assistant, and local/production configuration.
Work through it in order. Each step says where to find a value and where to put it.

You will end up with two config files that are **never committed**:

| File | Holds | Safe in the browser? |
|---|---|---|
| `frontend/.env.local` | Supabase URL, **publishable** key, API URL | Yes |
| `backend/.env` | Supabase URL, **secret** key, Anthropic key | **No — server only** |

---

## 1. Create the Supabase project

1. Go to <https://supabase.com/dashboard> → **New project**.
2. Name it `medvision`, choose a strong database password (store it in your password manager), and pick the region closest to you (for Kigali, a European region such as Frankfurt usually has the lowest latency).
3. Wait for the project to finish provisioning.

## 2. Apply the database schema

1. In the project, open **SQL Editor** → **New query**.
2. Paste the whole of `supabase/migrations/20261127000000_init.sql` and click **Run**.
3. Check **Table Editor**: you should see `profiles`, `analyses`, `notifications`, `assistant_conversations`, `assistant_messages`, `audit_events`.
4. Check **Storage**: a private bucket called `analysis-images` should exist.

The script is idempotent, so running it twice is harmless.

> Using the Supabase CLI instead? `supabase link --project-ref <ref>` then `supabase db push` applies the same file.

## 3. Collect your keys

Open **Project Settings → API Keys** (and **Data API** for the URL).

| Value | Looks like | Goes in |
|---|---|---|
| Project URL | `https://abcd1234.supabase.co` | both files |
| Publishable key | `sb_publishable_...` | `frontend/.env.local` |
| Secret key | `sb_secret_...` | `backend/.env` only |

If your project only shows the older keys, the **anon** key replaces the publishable key and the **service_role** key replaces the secret key. Both work.

**JWT signing:** new projects sign user tokens with asymmetric keys, which the backend verifies automatically from your project's public JWKS endpoint — nothing to copy. Only if **Project Settings → JWT Keys** shows you are still on the *Legacy JWT secret* do you need to copy that secret into `SUPABASE_JWT_SECRET` in `backend/.env`. (Migrating to the new signing keys there is recommended.)

## 4. Configure authentication and email

### URLs
**Authentication → URL Configuration**
- **Site URL:** `http://localhost:5173` for now; change to your production domain later.
- **Redirect URLs:** add
  - `http://localhost:5173/**`
  - `https://YOUR-PRODUCTION-DOMAIN/**` (once you have it)

The app sends users to `/dashboard` after confirming their email and to `/reset-password` from password-reset emails, so those paths must be allowed.

### Sign-up policy
**Authentication → Sign In / Providers → Email**
- Keep **Confirm email** on.
- Set **Minimum password length** to 10 to match the app's rule.
- If only invited people should use the platform, turn off **Allow new users to sign up** and invite them from **Authentication → Users → Invite**.

### Email delivery (important for production)
Supabase's built-in email sender is for testing only and is heavily rate-limited. Before inviting real users, connect your own SMTP provider:

1. Create an account with an email provider (Resend, Postmark, Amazon SES, Brevo and SendGrid all work). Verify a sending domain you own and add the DNS records they give you (SPF, DKIM).
2. In Supabase: **Authentication → Emails → SMTP Settings** → enable custom SMTP and enter the host, port, username, password and a sender such as `MedVision AI <no-reply@yourdomain>`.
3. In **Authentication → Emails → Templates**, edit **Confirm signup** and **Reset password** so the wording matches MedVision. Keep the `{{ .ConfirmationURL }}` placeholder.
4. Raise **Authentication → Rate Limits → emails per hour** to suit your usage.

## 5. Get the Anthropic key (assistant)

1. Sign in at <https://console.anthropic.com> → **API Keys** → **Create key**.
2. Add billing/credits under **Billing**; the assistant won't respond without them.
3. Put the key in `ANTHROPIC_API_KEY` in `backend/.env`.

Leave it empty to run without the assistant — the UI hides it and the API returns a clear message.

## 6. Run locally

### Backend (Python 3.11+)

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
pip install torch            # for your PyTorch model and Grad-CAM; match the version you train with
cp .env.example .env         # then fill in the values from steps 3 and 5
pytest                       # all tests should pass
uvicorn app.main:app --reload --port 8000
```

Check <http://localhost:8000/api/health/ready>. You want `"database": true`. Malaria will show `"not_deployed"` until you deploy the model (step 8). Interactive API docs are at <http://localhost:8000/docs> in development.

### Frontend (Node 20.19+ or 22.12+)

```bash
cd frontend
npm ci
cp .env.example .env.local   # fill in URL, publishable key, API URL
npm run dev
```

Open <http://localhost:5173>, create an account, confirm the email, and sign in.

## 7. Deploy

Any host works. A simple, low-cost combination:

**Backend → Render, Railway, Fly.io or a VM** using `backend/Dockerfile`.
- Set every variable from `backend/.env` in the host's environment settings, plus `ENVIRONMENT=production` and `CORS_ORIGINS=https://YOUR-FRONTEND-DOMAIN`.
- Give it at least 1 GB of RAM (PyTorch CPU inference).
- The model folder (`backend/model_store/malaria/`) must be present on the server: bake it into the image or mount it as a volume.
- Health check path: `/api/health`.

**Frontend → Vercel or Netlify.**
- Root directory: `frontend`. Build command `npm run build`, output `dist`.
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE_URL=https://YOUR-API-DOMAIN`.
- `frontend/vercel.json` already rewrites routes to `index.html` and sets security headers.

Then go back to step 4 and add the production URL to Supabase's Site URL and Redirect URLs.

## 8. Deploy the malaria model (after we finish building it)

Read `backend/model_store/README.md`. In short: put `model_card.json` and the weights in `backend/model_store/malaria/`, put the network class in `backend/app/ml/architectures/`, restart the API, and the workspace enables uploads. The model card is where every preprocessing decision from the notebooks is recorded, so inference matches training exactly.

## Security checklist before real users

- [ ] `backend/.env` and `frontend/.env.local` are not in git (`git status` should not list them).
- [ ] The secret key only exists on the backend host.
- [ ] Custom SMTP configured; email confirmation on.
- [ ] `ENVIRONMENT=production` (disables `/docs`) and `CORS_ORIGINS` lists only your frontend domain.
- [ ] HTTPS on both frontend and API.
- [ ] Supabase **Advisors → Security** shows no warnings.
- [ ] Point-in-time recovery or daily backups enabled in Supabase if you will store data you can't lose.
- [ ] Users told not to upload identifiable patient images; for any real clinical data, complete ethics/data-protection review first (Rwanda's Law No. 058/2021 on personal data protection applies to health data).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Frontend shows "Finish connecting the platform" | A `VITE_` variable is missing; restart `npm run dev` after editing `.env.local`. |
| "Cannot reach the MedVision server" | API not running, wrong `VITE_API_BASE_URL`, or CORS: add the frontend origin to `CORS_ORIGINS`. |
| Every request returns 401 | Token can't be verified. New projects: check `SUPABASE_URL` is exact. Legacy projects: set `SUPABASE_JWT_SECRET`. |
| "Database request failed (404)" | The migration hasn't been run on this project. |
| "Image storage rejected the upload" | The `analysis-images` bucket is missing — rerun the migration. |
| Confirmation email never arrives | Built-in email rate limit hit, or SMTP misconfigured; check **Authentication → Logs**. |
| Malaria page says "Awaiting model deployment" | Expected until step 8. `GET /api/modules` shows the load error if a card exists but fails. |
