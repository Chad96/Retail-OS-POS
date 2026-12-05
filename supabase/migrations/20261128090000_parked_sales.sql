-- Phase 4b: parked sales.
--
-- A cashier can set a half-built sale aside ("park" it) and pick it up again,
-- on this till or another one at the same branch. Rules:
--   * A parked sale is NOT a sale. Nothing is charged, no invoice number is
--     used, no stock moves. It is only a saved basket, so (unlike a completed
--     sale) it may be deleted: resuming takes it out of the list.
--   * It stores WHAT is in the basket (items, quantities, discounts), never a
--     price, VAT amount or total. When it is resumed the till is given the
--     CURRENT price, VAT rate and availability of each item, so a parked sale
--     can never carry a stale price into a real one.
--   * Browsers never write here. They read their own branch's list through Row
--     Level Security; the backend does every write with the verified business.

create table public.parked_sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  parked_by uuid not null,
  -- An optional name to recognise it by ("Lady in the blue coat").
  label text check (label is null or char_length(label) between 1 and 60),
  -- {"items": [{"variantId", "quantity", "discount"?}], "discount"?: {...}}
  -- The backend validates the shape; this keeps it a bounded object.
  cart jsonb not null check (jsonb_typeof(cart) = 'object' and pg_column_size(cart) <= 65536),
  item_count integer not null check (item_count between 1 and 100),
  -- A short description for the list, written by the backend from the catalogue.
  summary text not null check (char_length(summary) <= 200),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id)
    on delete cascade
);
create index parked_sales_branch_idx
  on public.parked_sales (business_id, branch_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.parked_sales enable row level security;

-- Whoever can ring up sales at a branch can see its parked ones: a customer may
-- come back to a different till.
create policy parked_sales_select on public.parked_sales
  for select to authenticated using (
    private.has_permission(business_id, 'sales.create')
    and private.has_branch_access(business_id, branch_id)
  );

grant select on public.parked_sales to authenticated;
grant all on public.parked_sales to service_role;
