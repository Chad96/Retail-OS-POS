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
| `GET /v1/products/export` | business, `products.view` | Download variants as CSV (`status`, `categoryId`); cost column only with `products.view_costs`; spreadsheet formulas neutralised |
| `POST /v1/products/import` | business, `products.manage` | Import a CSV sent as the request body (`Content-Type: text/csv`, up to 2,000 rows and 2 MB); `dryRun=true` previews and rolls back; `updateExisting=false` only adds; all or nothing; a bad file returns every problem with its line in `error.details.rows` |
| `PUT /v1/products/:productId/image` | business, `products.manage` | Set the main picture; the body is the file (`image/jpeg`, `image/png` or `image/webp`, up to 5 MB). Checked, upright, shrunk to 800 px, stored as WebP without metadata |
| `DELETE /v1/products/:productId/image` | business, `products.manage` | Remove the picture |
| `POST /v1/sales` | business, `sales.create` | Ring up a sale. The body says only what is sold and how it is paid (strict: prices, VAT, totals and ids are rejected); the database prices it, takes payment and stock and assigns the invoice number. 201 for a new sale, 200 with `replayed: true` when the same `idempotencyKey` was already used. Discounts need `sales.discount` |
| `GET /v1/sales?branchId=` | business, `sales.view` | Sales at a branch, newest first (`query` finds an invoice number, paginate) |
| `GET /v1/sales/:saleId` | business, `sales.view` | One sale with its lines, payments and a VAT summary grouped by rate. There is no way to change or delete a sale |
| `GET /v1/variants/lookup?code=` | business, `products.view` | Find a sellable variant by exact barcode or SKU (used by the till from Phase 4) |
| `PATCH /v1/variants/:variantId` | business, `products.manage` | Edit name, SKU, price, activity; changing cost needs `products.view_costs` |
| `POST /v1/variants/:variantId/barcodes`, `DELETE /v1/barcodes/:barcodeId` | business, `products.manage` | Add or remove a barcode (unique per business) |
| `GET /v1/stock?branchId=` | business, `inventory.view` | Stock for one branch: tracked items with level, reorder level, low flag; search, `status=low|out`, paginate. Cost and value only with `products.view_costs` |
| `GET /v1/stock/summary?branchId=` | business, `inventory.view` | Item, low and out-of-stock counts and (with costs) stock value |
| `GET /v1/stock/movements?branchId=` | business, `inventory.view` | Movement history, newest first (`variantId` to narrow to one item) |
| `POST /v1/stock/adjustments` | business, `inventory.adjust` | Add or remove stock with a reason; refuses to go below zero |
| `POST /v1/stock/movements/:movementId/reverse` | business, `inventory.adjust` | Undo a movement with a new reversing movement (once only) |
| `PUT /v1/stock/reorder-level` | business, `inventory.adjust` | Set or clear (null) the low-stock level for an item in a branch |
| `GET /v1/transfers?branchId=` | business, `inventory.view` | Transfers sent from or arriving at a branch (`status`, paginate) |
| `GET /v1/transfers/:transferId` | business, `inventory.view` | One transfer with items sent and received |
| `POST /v1/transfers` | business, `inventory.adjust` | Send stock to another branch (leaves the source immediately; all or nothing) |
| `POST /v1/transfers/:transferId/receive` | business, `inventory.adjust` | Confirm what arrived; list only items that came up short; once only |
| `POST /v1/transfers/:transferId/cancel` | business, `inventory.adjust` | Cancel an in-transit transfer; the stock returns to the sender |
| `GET /v1/stocktakes?branchId=` | business, `inventory.view` | Stocktakes for a branch (`status`, paginate) |
| `GET /v1/stocktakes/:stocktakeId` | business, `inventory.view` | One stocktake with progress (items, counted, with a difference) |
| `GET /v1/stocktakes/:stocktakeId/lines` | business, `inventory.view` | Its items with expected, counted and difference; `filter=uncounted|variance`, search, paginate |
| `POST /v1/stocktakes` | business, `inventory.adjust` | Start counting a branch (optionally one category); one at a time per branch |
| `PUT /v1/stocktakes/:stocktakeId/counts` | business, `inventory.adjust` | Record (or clear with null) the count for one item |
| `POST /v1/stocktakes/:stocktakeId/complete` | business, `inventory.adjust` | Apply the differences found; all or nothing; once only |
| `POST /v1/stocktakes/:stocktakeId/cancel` | business, `inventory.adjust` | Discard the count; no stock changes |

## Adding endpoints

Follow the module layout (`routes`, `controller`, `service`, `repository`, `schema`), guard each route with `guards.authorize('<permission>')` (or `guards.authenticate` for user-level routes), parse input with a strict Zod schema, and map database errors with `throwIfError`. Add the route to the table above, and add API integration tests that cover: no token, wrong business, missing permission, and cross-tenant access by id.
