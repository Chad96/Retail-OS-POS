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
| `GET /v1/categories` | business, `products.view` | Product categories (`?includeArchived=true` to include archived) |
| `POST /v1/categories`, `PATCH /v1/categories/:categoryId` | business, `products.manage` | Add, rename, archive or restore a category |
| `GET /v1/tax-categories` | business, `products.view` | VAT categories with today's rate and rate history |
| `POST /v1/tax-categories` | business, `business.manage` | New VAT category with its first rate |
| `POST /v1/tax-categories/:taxCategoryId/rates` | business, `business.manage` | Add a new dated rate (earlier rates are never changed) |
| `GET /v1/products` | business, `products.view` | Search (name, SKU, barcode), filter by category/status, paginate. Cost prices only with `products.view_costs` |
| `GET /v1/products/:productId` | business, `products.view` | One product with variants, barcodes and the VAT inside each price |
| `POST /v1/products` | business, `products.manage` | Create a product with its default variant, price and barcodes |
| `PATCH /v1/products/:productId` | business, `products.manage` | Edit details, archive or restore |
| `POST /v1/products/:productId/variants` | business, `products.manage` | Add a variant |
| `GET /v1/variants/lookup?code=` | business, `products.view` | Find a sellable variant by exact barcode or SKU (used by the till from Phase 4) |
| `PATCH /v1/variants/:variantId` | business, `products.manage` | Edit name, SKU, price, activity; changing cost needs `products.view_costs` |
| `POST /v1/variants/:variantId/barcodes`, `DELETE /v1/barcodes/:barcodeId` | business, `products.manage` | Add or remove a barcode (unique per business) |
| `GET /v1/stock?branchId=` | business, `inventory.view` | Stock for one branch: tracked items with level, reorder level, low flag; search, `status=low|out`, paginate. Cost and value only with `products.view_costs` |
| `GET /v1/stock/summary?branchId=` | business, `inventory.view` | Item, low and out-of-stock counts and (with costs) stock value |
| `GET /v1/stock/movements?branchId=` | business, `inventory.view` | Movement history, newest first (`variantId` to narrow to one item) |
| `POST /v1/stock/adjustments` | business, `inventory.adjust` | Add or remove stock with a reason; refuses to go below zero |
| `POST /v1/stock/movements/:movementId/reverse` | business, `inventory.adjust` | Undo a movement with a new reversing movement (once only) |
| `PUT /v1/stock/reorder-level` | business, `inventory.adjust` | Set or clear (null) the low-stock level for an item in a branch |

## Adding endpoints

Follow the module layout (`routes`, `controller`, `service`, `repository`, `schema`), guard each route with `guards.authorize('<permission>')` (or `guards.authenticate` for user-level routes), parse input with a strict Zod schema, and map database errors with `throwIfError`. Add the route to the table above, and add API integration tests that cover: no token, wrong business, missing permission, and cross-tenant access by id.
