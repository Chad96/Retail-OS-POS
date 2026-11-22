# Authentication, tenancy and access control (Phase 2)

Design rationale is in [ADR 0004](../decisions/0004-auth-and-tenancy-model.md). This page describes how it works and how to extend it safely.

## Concepts

| Concept | Meaning |
| --- | --- |
| **User** | A person with a Supabase Auth account (`auth.users`) and a `profiles` row (name, email) created automatically at sign-up. |
| **Business** | The tenant. A user may belong to several. |
| **Branch** | A location of a business (`code` unique per business). |
| **Membership** | A user's place in one business: role, `active`/`disabled`, and branch access (all branches, or a chosen set). |
| **Role / permission** | A role is a named set of permissions, per business. Each new business gets three system roles. |
| **Invitation** | A one-time, expiring, email-bound link that lets someone join a business. |

### System roles and permissions

| Permission | Owner | Manager | Cashier |
| --- | :-: | :-: | :-: |
| `business.view` | yes | yes | yes |
| `business.manage` | yes | | |
| `branches.view` | yes | yes | yes |
| `branches.manage` | yes | | |
| `employees.view` | yes | yes | |
| `employees.manage` | yes | yes | |
| `roles.view` | yes | yes | |
| `audit.view` | yes | yes | |
| `products.view` | yes | yes | yes |
| `products.view_costs` | yes | yes | |
| `products.manage` | yes | yes | |
| `inventory.view` | yes | yes | yes |
| `inventory.adjust` | yes | yes | |
| `sales.create` | yes | yes | yes |
| `sales.view` | yes | yes | yes |
| `sales.discount` | yes | yes | |
| `sales.refund` | yes | yes | |

Extra rules enforced in the database (`update_membership`, `create_invitation`): only owners can grant ownership or change an owner's role/status; nobody can change their own role or status; a business always keeps one active owner. Staff are **disabled, never deleted**, so history stays attributable.

## What happens on a request

```
Browser                         Backend (Fastify)                        Database
  |  Authorization: Bearer <JWT>     |                                       |
  |  X-Business-Id: <uuid>           |                                       |
  |--------------------------------->| 1. verify JWT with Supabase Auth      |
  |                                  |    (bad token -> 401; auth down -> 503)|
  |                                  | 2. load caller's ACTIVE membership    |
  |                                  |    in that business (service role,    |
  |                                  |    filtered by the VERIFIED user id)  |
  |                                  | 3. permission check -> else 403       |
  |                                  | 4. validate body (Zod, strict)        |
  |                                  | 5a. reads: client acting AS the user -|-> RLS filters rows
  |                                  | 5b. writes: service role / SQL fn ----|-> re-checks, audits
```

Nothing in the browser is trusted for security. Frontend permission checks (`workspace.can(...)`, hidden buttons, route guards) only tidy the interface.

## Flows

**Sign up.** `/signup` → Supabase Auth creates the user (a trigger creates the profile) → the route guard sends a user with no business to `/onboarding` → `POST /v1/businesses` calls `create_business`, which in one transaction creates the business, roles, first branch, owner membership and an audit entry.

**Invite.** An owner/manager opens Employees → *Invite employee* (`POST /v1/invitations`). The API returns a link `…/accept-invite#token=…` **once**. There is no email delivery yet, so the inviter sends the link. Creating a new invitation for the same email cancels earlier pending ones.

**Accept.** The invitee opens the link (the token is moved from the URL fragment into `sessionStorage` and scrubbed from the address bar), signs in or signs up with the invited email, and clicks *Accept invitation* (`POST /v1/invitations/accept`). A wrong email, expired, revoked or reused token all give the same generic 404.

**Disable.** Disabling a membership takes effect on the person's very next request (permissions are resolved on every call).

## Error conventions

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` / `BAD_REQUEST` | Bad input (field errors under `error.details.fieldErrors`) or malformed JSON |
| 401 | `UNAUTHORIZED` | Missing or invalid/expired token; the client signs out |
| 403 | `FORBIDDEN` | Not a member, or role lacks the permission |
| 404 | `NOT_FOUND` | Not found *within the caller's business* (also used for every invalid-invitation case) |
| 409 | `CONFLICT` | Duplicate code, already a member, last active branch/owner |
| 429 | `RATE_LIMITED` | Too many requests |
| 503 | `SERVICE_UNAVAILABLE` | Auth service temporarily unavailable; retry, do not sign out |

## Rate limits

Per client IP (in-memory): 600 requests/minute globally; business creation 10/hour; invitation creation 30/hour; invitation acceptance 10 per 10 minutes. Behind a load balancer set Fastify's `trustProxy` first (Phase 11) or every user shares one address. Disable only for automated tests via `RATE_LIMIT_ENABLED=false`.

## Adding a feature that touches tenant data

1. Give the table a `business_id` (and `branch_id` where relevant) with composite foreign keys `(id, business_id)` so rows cannot cross tenants.
2. `alter table … enable row level security`; add `select` policies using `private.is_member`, `private.has_permission` or `private.has_branch_access`.
3. Grant `select` to `authenticated` and nothing else; writes go through the backend. (Default privileges for `anon`/`authenticated` are revoked, so forgetting a grant fails safe.)
4. New permission? Insert into `permissions` and call `private.grant_permission_to_system_roles('key', array['owner', …])` so existing businesses get it.
5. Backend: guard the route with `guards.authorize('your.permission')`, parse input with a strict Zod schema, read via `ctx.db.forUser(token)`, write via the service client scoped by `business.businessId`, and record an audit entry.
6. Add a tenant-isolation test next to `backend/tests/integration/rls.test.ts`.

## Known limitations (deliberately out of Phase 2)

- No password reset or "forgot password" screen, and no profile editing (name/email/password change).
- Invitations are not emailed; email confirmation is off locally and must be enabled (with real email sending) for production.
- The audit log is written but has no viewing screen or endpoint yet (`audit.view` is defined).
- No UI for custom roles; branch access is stored but no business data exists yet for it to filter.
- The active branch chosen in the top bar is a client-side convenience; features acting on a branch must verify it server-side.
- Sessions live in `localStorage` (see ADR 0004); a Content-Security-Policy is planned for Phase 11.
