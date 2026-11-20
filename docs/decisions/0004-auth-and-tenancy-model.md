# ADR 0004: Authentication and multi-tenancy model

## Status

Accepted (Phase 2).

## Context

RetailOS serves many independent businesses from one deployment. A bug that lets one business read or change another's data would be the worst failure the product can have, and the browser (which holds a valid user token) must be treated as hostile. The master specification requires: a business as the tenant boundary, server-side verification of tokens and membership, never trusting `business_id`/role/permissions from the browser, PostgreSQL Row Level Security, and auditable changes.

## Decision

1. **Identity is Supabase Auth** (email and password). The browser uses the public key for sign-in only; all business data flows through our backend.
2. **The tenant is the business.** Every tenant-owned row carries `business_id`. Composite foreign keys `(id, business_id)` make cross-tenant links impossible at the database level (e.g. a membership cannot reference another business's role or branch).
3. **Authorisation is role based and resolved on the server.** A user belongs to businesses through `memberships`, each with a role; roles hold permissions (`role_permissions`). The backend verifies the access token on every protected request, then looks up the caller's membership in the business named by `X-Business-Id`. That header is treated as a *request*, honoured only if the verified caller has an active membership there. Non-members and unknown businesses get the same 403.
4. **Defence in depth with RLS.** RLS is on for every table and denies by default. The `authenticated` role can only `SELECT`, and only rows its memberships permit; it has no write privileges at all. Reads in the backend use a client acting as the caller, so the database re-checks tenancy even if application code is wrong.
5. **Writes go through the backend.** Simple writes use the service-role client after the backend's permission check, always scoped by the verified business id. Multi-step or security-critical changes (`create_business`, `create_invitation`, `accept_invitation`, `update_membership`) are `SECURITY DEFINER` SQL functions executable only by `service_role`. They run in one transaction, re-check the actor's permission themselves, enforce the owner rules, and write the audit log.
6. **Invitations are bearer secrets.** A 256-bit random token travels in the URL fragment (never sent to servers or logs); only its SHA-256 hash is stored; it is single-use, expires after 7 days, and is bound to the invited email. Every invalid state returns the same generic error so tokens cannot be probed.
7. **Ownership rules live in the database:** only owners can grant or change ownership; people cannot change their own role or status; a business always keeps an active owner (serialised with row locks so concurrent demotions cannot orphan a business).
8. **Audit log is append-only**, enforced by triggers and revoked privileges, even against the service role.
9. **Transient failures are not authentication failures.** If Supabase Auth is unreachable, the API answers 503 (clients retry) rather than 401 (clients sign the user out).

## Consequences

- Tenant isolation is tested at three levels against a real Postgres: direct database access with real user tokens (the attacker's view), the HTTP API, and full browser journeys. The RLS suite was verified to fail when a policy is deliberately weakened.
- Each protected request costs a token verification call plus membership lookups. Acceptable now; consider local JWT verification and short-lived caching in Phase 11.
- The browser stores the Supabase session in `localStorage` (inherent to a browser SPA). XSS is therefore the main risk; the DOM builder avoids `innerHTML`, and a strict Content-Security-Policy is a Phase 11 item.
- New tables must be added with RLS, explicit `grant`s (default privileges for `anon`/`authenticated` are revoked), and a tenant-isolation test. Later phases that act on a branch must call `private.has_branch_access` and have the server verify the branch.
- Custom roles are supported by the schema but have no UI yet.
