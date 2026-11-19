# Database documentation

No schema exists yet. `supabase/migrations/` is empty and `supabase/seed.sql` is a placeholder.

When migrations start (Phase 2 — identity/RLS; Phase 3 — products/inventory), this directory should gain:
- An entity-relationship diagram.
- A description of the tenant-isolation model (`business_id` / `branch_id` on every business-owned table) and how RLS policies enforce it.
- The money/rounding policy (integer minor units or `NUMERIC`, documented precision and rounding rule).
- A migration-authoring and rollback guide.

See the master prompt's "Database domains and core entities" table for the planned domains (business, identity/access, products, inventory, sales, payments, registers, customers, suppliers/purchasing, platform operations).
