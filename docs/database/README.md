# Database

PostgreSQL via Supabase. The schema lives only in version-controlled SQL migrations in [supabase/migrations/](../../supabase/migrations/) - never edit the hosted database by hand.

## Tenancy model

A **business** is the tenant. Every tenant-owned table carries `business_id`; related rows are tied together with composite foreign keys `(id, business_id)`, so the database itself rejects a row that points at another business's role, branch or membership. See [auth-and-tenancy.md](../architecture/auth-and-tenancy.md) and [ADR 0004](../decisions/0004-auth-and-tenancy-model.md).

## Entity-relationship diagram (Phase 2)

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : "has"
  AUTH_USERS ||--o{ MEMBERSHIPS : "belongs through"
  BUSINESSES ||--o{ BRANCHES : "has"
  BUSINESSES ||--o{ ROLES : "defines"
  BUSINESSES ||--o{ MEMBERSHIPS : "has"
  BUSINESSES ||--o{ INVITATIONS : "issues"
  BUSINESSES ||--o{ AUDIT_LOG : "records"
  ROLES ||--o{ ROLE_PERMISSIONS : "grants"
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : "is granted by"
  ROLES ||--o{ MEMBERSHIPS : "assigned to"
  MEMBERSHIPS ||--o{ MEMBERSHIP_BRANCHES : "limited to"
  BRANCHES ||--o{ MEMBERSHIP_BRANCHES : "accessible by"
  ROLES ||--o{ INVITATIONS : "offered"

  BUSINESSES { uuid id PK
    text name
    text vat_number
    char currency_code "ZAR"
    text timezone }
  BRANCHES { uuid id PK
    uuid business_id FK
    text code "unique per business"
    boolean is_active }
  ROLES { uuid id PK
    uuid business_id FK
    text key "owner manager cashier"
    boolean is_system }
  MEMBERSHIPS { uuid id PK
    uuid business_id FK
    uuid user_id FK
    uuid role_id FK
    text status "active disabled"
    boolean all_branches }
  INVITATIONS { uuid id PK
    uuid business_id FK
    text email
    text token_hash "SHA-256 only"
    timestamptz expires_at }
  AUDIT_LOG { bigint id PK
    uuid business_id FK
    uuid actor_user_id
    text action "append-only" }
```

## Tables

| Table | Purpose | Browser (`authenticated`) can read |
| --- | --- | --- |
| `profiles` | Name and email per user, created by a trigger on sign-up | own row; others only if they share a business and the viewer has `employees.view` |
| `businesses` | The tenant | businesses the user is an active member of |
| `branches` | Locations (`code` unique per business) | branches the user has access to |
| `permissions` | Global catalogue of permission keys | all (not sensitive) |
| `roles` | Per-business roles (`owner`, `manager`, `cashier`) | roles of their businesses |
| `role_permissions` | Which permission each role holds | those of their businesses' roles |
| `memberships` | A user's role, status and branch scope in a business | own; all in a business with `employees.view` |
| `membership_branches` | The branches a restricted membership may use | via `memberships` visibility |
| `invitations` | Pending joins (stores only a token hash) | with `employees.manage` |
| `audit_log` | Append-only record of changes | with `audit.view` |
| `tax_categories` | VAT categories (standard, zero-rated, exempt) | with `products.view` |
| `tax_rates` | Dated, append-only VAT rates in basis points | with `products.view` |
| `categories` | Product categories (archived, never deleted) | with `products.view` |
| `products` | What you sell: name, category, VAT category, unit, stock tracking, and `image_path` (the picture's object path in the private `product-images` bucket) | with `products.view` |
| `product_variants` | The sellable unit: SKU (unique per business, case-insensitive) and selling price in cents (VAT-inclusive) | with `products.view` |
| `variant_costs` | Cost price, kept apart so it needs a stricter permission | with `products.view_costs` |
| `barcodes` | Several per variant, unique per business | with `products.view` |
| `stock_levels` | Current quantity and reorder level per branch and variant (kept in step with the ledger) | with `inventory.view` for branches the user can access |
| `stock_movements` | Append-only ledger of every change, with reason, note, actor and unit cost at the time; transfers and stocktakes are linked by `source_type` / `source_id` | same as `stock_levels` |
| `stock_transfers`, `stock_transfer_items` | Two-step transfers between branches, with quantity sent and received | with `inventory.view` for either branch |
| `invoice_series` | The numbered series per business (backend only, no browser access) | nobody |
| `sales`, `sale_items`, `sale_payments` | Completed sales: immutable, with a snapshot of what was sold, its VAT and how it was paid | with `sales.view` for branches the user can access |
| `sale_item_costs` | What each sold line cost, kept apart behind the cost permission | with `products.view_costs` |
| `refunds`, `refund_items`, `refund_payments` | Refunds (credit notes) against completed sales: immutable, linked to the sale line they return, with the money paid back (card references included). Numbered `CN-000001`... in their own gap-free series | with `sales.view` for branches the user can access |
| `registers`, `shifts` | Tills at a branch and the shifts worked on them: opening float, counted cash, expected cash and the difference, fixed at close. Sales and refunds carry a `shift_id` filled in by a trigger | registers: `registers.view`; shifts: your own, or all with `registers.manage` |
| `cash_movements` | Cash in, cash out and payouts against a shift, each with a reason and who recorded and approved it. Append-only | visible with the shift (your own, or all with `registers.manage`) |
| `suppliers`, `purchasing_settings` | Businesses you buy from (archived, never deleted), and the one-row-per-business approval limit for purchase orders | with `purchases.view` (owner and manager only: it includes seeing costs) |
| `purchase_orders`, `purchase_order_lines` | What the business means to buy: draft, submitted, approved, part received, received, closed short or cancelled; costs in cents excluding VAT. Fixed by triggers once submitted; never deleted. Numbered `PO-000001`... on submission | with `purchases.view` for branches the user can access |
| `goods_receipts`, `goods_receipt_lines` | Deliveries counted against a purchase order: a draft count, then confirmed (stock moves, numbered `GRN-000001`...) or discarded. Confirmed notes are immutable | with `purchases.view` for branches the user can access |
| `variant_cost_history` | Every change to a product's cost price, with source (first cost, edited, delivery), who and which note. Append-only | with `products.view_costs` |
| `customers`, `customer_details` | Optional customer profiles. Name, phone and marketing consent are visible to anyone who sells; email, VAT number, address and notes sit in a separate table for `customers.manage` only. Archived or anonymised, never deleted; an anonymised customer is frozen by a trigger | `customers`: `customers.view`; `customer_details`: `customers.manage` |
| `sale_customers` | Which customer a sale was for. Insert-only, written with the sale | `customers.manage` |
| `loyalty_settings`, `loyalty_rewards` | Whether a business's loyalty programme is on and its points per R1; the rewards (points for a fixed amount off a sale) | with `loyalty.view` |
| `loyalty_ledger` | Every change to a customer's points (earn, redeem, refund, adjustment). Append-only; the running total is `customers.loyalty_points`, kept by the same functions | with `loyalty.manage` |
| `parked_sales` | Baskets set aside at the till: items, quantities and discounts only, never prices. Disposable (not a sale); written only by the backend | with `sales.create` for branches the user can access |
| `stocktakes`, `stocktake_lines` | Counts of a branch, with what was expected when each item was counted | with `inventory.view` for the branch |

Reports (`public.sales_report`) are a function, not a table: it reads the immutable sale, refund and cost rows and returns the whole report, so no report data is stored. It is callable only by the backend, re-checks `reports.view` and branch access, and only returns cost and profit to `reports.view_costs`. Phase 8b adds `public.stock_valuation_report`, `public.vat_report` and `public.register_reconciliation` on the same terms (functions, service-role only, permission and branch checks inside), plus the helper `private.report_branches`.

Phase 9a adds `business_settings` (offline selling switch, read by people who sell, written only through `public.set_offline_settings` which needs `business.manage` and audits), and the immutable, browser-unreadable `catalogue_snapshots` and `catalogue_snapshot_data` written by `public.take_catalogue_snapshot` (see [offline.md](../architecture/offline.md)). Phase 9b adds `public.offline_sales` (one row per offline sale: device, local reference, snapshot, sold-at time, conflicts and review status; never deleted, only its review columns may change; readable with `sales.view` at the branch) and `public.create_offline_sale`, and re-declares `public.create_sale` so it can price from a verified snapshot (the override is a transaction-local setting set only by `create_offline_sale`).

Phase 9c adds the `offline.review` permission (owners and managers) and `public.list_offline_sales` / `public.review_offline_sale`: both service-role only, both re-check the permission and branch access, and a review only fills `offline_sales`' review columns (status, reviewed by, reviewed at, note) and writes an audit entry.

`authenticated` and `anon` have **no insert, update or delete privileges anywhere**. All writes use the backend's service role.

## Row Level Security

Enabled on every table, deny by default. Policies call helper functions in the `private` schema (not exposed by the API):

`private.is_member(business)`, `private.has_permission(business, permission)`, `private.user_has_permission(user, business, permission)`, `private.has_branch_access(business, branch)`, `private.can_view_profile(user)`.

They are `SECURITY DEFINER` with an empty `search_path` so they can read `memberships` without recursing into the policies that call them.

## SQL functions

Callable only by `service_role` (revoked from `public`, `anon`, `authenticated`); each re-checks the actor's permission. Errors use custom SQLSTATEs the API maps to HTTP codes: `RO001` forbidden, `RO002` not found, `RO003` conflict, `RO004` invalid request.

| Function | What it does, atomically |
| --- | --- |
| `create_business` | business + system roles + first branch + owner membership + audit entry |
| `create_invitation` | validates role/branches, cancels earlier pending invites for the email, stores the token hash |
| `accept_invitation` | checks token, expiry and email match; creates the membership and marks the invite used |
| `update_membership` | role/status/branch changes with the ownership rules (see auth-and-tenancy.md) |
| `create_tax_category`, `set_tax_rate` | VAT categories and new dated rates (`business.manage`) |
| `create_product`, `add_variant`, `update_product`, `update_variant` | Catalogue writes; each re-checks permission and writes the audit log |
| `record_stock_movement`, `reverse_stock_movement`, `set_reorder_level` | The only ways stock changes (`inventory.adjust`, branch access checked); lock the level row, write the ledger line and the audit entry together |
| `create_stock_transfer`, `receive_stock_transfer`, `cancel_stock_transfer` | Transfers: send (all or nothing), confirm what arrived (once), cancel (stock returns); each locks the transfer and writes ledger lines and audit together |
| `start_stocktake`, `record_stocktake_count`, `complete_stocktake`, `cancel_stocktake` | Stocktakes: one counting per branch, expected remembered per item, completion applies only the difference |
| `create_sale` | Prices a sale itself (VAT, discounts, cash rounding), validates and records payment, takes the stock, assigns the gap-free invoice number and writes the audit entry, all atomically and idempotently |
| `search_stocktake_lines`, `stocktake_progress` | Read-only stocktake lines and progress, run as the caller so RLS applies |
| `import_products` | Applies a whole validated CSV in one transaction using `create_product` / `update_product` / `update_variant`; a preview raises `RO005` carrying the result, so everything it did is rolled back |
| `set_product_image` | The only way `image_path` changes: re-checks permission, accepts only `<business>/<product>/<name>.webp`, audits, returns the replaced path |
| `search_stock`, `stock_summary` | Read-only branch stock search and totals, run as the caller so RLS applies (cost columns are null without `products.view_costs`) |
| `search_products` | Read-only search (name/SKU substring, barcode prefix) with an exact total, run as the caller so RLS applies |

## Working with migrations

```bash
npm run db:start        # start a local Supabase in Docker (Postgres + Auth + API), applies migrations
npm run db:reset        # rebuild the local database from migrations (destroys local data)
npm run db:stop         # stop it
npm run test:integration  # RLS + API tests against the local database
```

Create a migration with `supabase migration new <name>`, write idempotent-safe SQL, run `npm run db:reset`, and run the integration tests. Never edit a migration that has been applied to the hosted project; add a new one. Migrations are forward-only: to undo a change, write a new migration.

Applying to the hosted project (a deliberate, reviewed step - see [deployment](../deployment/README.md)): `supabase link --project-ref <ref>` then `supabase db push`.

## Conventions to keep

- Every new tenant table: `business_id`, composite FKs, RLS enabled, `select` policies, explicit grants, a tenant-isolation test.
- Money is stored as integer minor units or `NUMERIC` with a documented rounding rule (Phase 3+).
- Completed financial records are immutable; use reversal/adjustment records (Phase 4+).
- `seed.sql` stays empty: no demo data in any environment's migration path.
