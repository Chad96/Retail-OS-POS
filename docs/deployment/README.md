# Deployment documentation

Target deployment shape (see master prompt §1, §12B). Hosting is Phase 11 work; this page records what Phase 2 requires of any environment.

- **Frontend:** static build (`npm run build:frontend`) deployed to Vercel, with preview environments per branch/PR. `frontend/vercel.json` rewrites all paths to `index.html` (so deep links work) and sets cache headers.
- **Backend:** long-running Node process (Fastify does not run well as a serverless function) on Render or an equivalent host.
- **Database/Auth:** Supabase-hosted PostgreSQL + Auth.
- **Monitoring:** Sentry (or equivalent) for error visibility, Pino JSON logs shipped to the host's log aggregation.

Deployment choices are meant to stay replaceable: nothing in the application code assumes a specific host beyond "an HTTPS endpoint" and "a long-running Node process".

## Environment variables

| Where | Variable | Notes |
| --- | --- | --- |
| Backend | `SUPABASE_URL`, `SUPABASE_ANON_KEY` | From Supabase → Project Settings → API |
| Backend | `SUPABASE_SERVICE_ROLE_KEY` | **Secret.** Backend only, never the frontend bundle, never committed |
| Backend | `CORS_ORIGIN` | Exact frontend origin(s), comma separated |
| Backend | `RATE_LIMIT_ENABLED` | Leave `true` (default). Only automated test runs set `false` |
| Frontend (build time) | `VITE_API_BASE_URL` | Public URL of the backend |
| Frontend (build time) | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Public values. **Never** put the service-role/secret key in a `VITE_` variable |

Treat any key that has ever been pasted into a chat, ticket or log as exposed and rotate it.

## Hosted Supabase checklist

1. **Apply the schema:** `supabase link --project-ref <ref>` (enter the database password when prompted), review with `supabase db push --dry-run`, then `supabase db push`. Do this only from a reviewed commit.
2. **Authentication → Sign In / Providers → Email:** enable email sign-ups; set **minimum password length to 8** (matches the sign-up form and `supabase/config.toml`).
3. **Email confirmation:** turn **on** for production, and configure transactional email (custom SMTP, e.g. Resend), because Supabase's built-in sender is heavily rate limited. During development it can stay off.
4. **Authentication → URL Configuration:** set **Site URL** to the deployed frontend and add preview URLs to the redirect allow-list.
5. **API keys:** use the new publishable/secret keys; rotate the secret key if it was ever exposed.
6. **Backups:** enable point-in-time recovery or scheduled backups on a paid plan before real customer data is stored (Phase 11).

## Behind a load balancer

The API rate-limits per client IP. Behind a proxy or load balancer, configure Fastify's `trustProxy` so the real client address is used; otherwise every user shares one address (a Phase 11 task).
