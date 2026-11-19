# Deployment documentation

Target deployment shape (see master prompt §1, §12B), not yet implemented — this is Phase 11 work:

- **Frontend:** static build (`npm run build:frontend`) deployed to Vercel, with preview environments per branch/PR.
- **Backend:** long-running Node process (Fastify does not run well as a serverless function) on Render or an equivalent host.
- **Database/Auth:** Supabase-hosted PostgreSQL + Auth.
- **Monitoring:** Sentry (or equivalent) for error visibility, Pino JSON logs shipped to the host's log aggregation.

Deployment choices are meant to stay replaceable — nothing in the application code should assume a specific host beyond "an HTTPS endpoint" and "a long-running Node process."

Required secrets at deploy time (see `.env.example`): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (backend only, never the frontend bundle), `CORS_ORIGIN`.
