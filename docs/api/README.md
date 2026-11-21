# API documentation

The backend serves live OpenAPI/Swagger documentation at `/docs` (`@fastify/swagger` + `@fastify/swagger-ui`) - run the backend and visit http://localhost:4000/docs. Authentication, error format and rate limits are described in [auth-and-tenancy.md](../architecture/auth-and-tenancy.md).

All endpoints except `/health` require `Authorization: Bearer <Supabase access token>`. Endpoints marked **business** also need an `X-Business-Id` header naming the business to work in; the server checks the caller's membership and permission there. Request bodies are validated with strict Zod schemas (unknown fields are rejected).

## Endpoints (v1)

| Method and path | Needs | Purpose |
| --- | --- | --- |
| `GET /health` | nothing | Liveness probe |
| `GET /v1/me` | token | Profile and every business the user can work in, with role, permissions and branch access |
| `POST /v1/businesses` | token | Create a business (and first branch); caller becomes owner. Rate limited |
| `GET /v1/business` | business, `business.view` | Business details |
| `PATCH /v1/business` | business, `business.manage` | Rename, set VAT number |
| `GET /v1/branches` | business, `branches.view` | Branches the caller may use |
| `POST /v1/branches` | business, `branches.manage` | Add a branch |
| `PATCH /v1/branches/:branchId` | business, `branches.manage` | Edit or deactivate (never the last active one) |
| `GET /v1/employees` | business, `employees.view` | Members with role, status and branch access |
| `PATCH /v1/employees/:membershipId` | business, `employees.manage` | Change role, status, branch access (ownership rules apply) |
| `GET /v1/roles` | business, `roles.view` | Roles with their permissions |
| `GET /v1/invitations` | business, `employees.manage` | Pending invitations (never includes tokens) |
| `POST /v1/invitations` | business, `employees.manage` | Invite by email; returns the one-time token once. Rate limited |
| `DELETE /v1/invitations/:invitationId` | business, `employees.manage` | Cancel a pending invitation |
| `POST /v1/invitations/accept` | token | Redeem an invitation addressed to the caller's email. Rate limited |

## Adding endpoints

Follow the module layout (`routes`, `controller`, `service`, `repository`, `schema`), guard each route with `guards.authorize('<permission>')` (or `guards.authenticate` for user-level routes), parse input with a strict Zod schema, and map database errors with `throwIfError`. Add the route to the table above, and add API integration tests that cover: no token, wrong business, missing permission, and cross-tenant access by id.
