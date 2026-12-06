-- Phase 6b: receiving goods, goods-received notes, and cost-price history.
--
-- Receiving is TWO steps, as the spec asks: someone counts what arrived and
-- records it on a goods-received note (GRN), which is a DRAFT; only when it is
-- CONFIRMED does stock move. Nothing about a draft touches stock or cost.
--
-- Rules this migration enforces:
--   * Stock moves only on confirm, inside one transaction: the stock ledger gets
--     a 'purchase_receipt' movement per line (tied to the GRN), costs may update,
--     the GRN gets its gap-free number (GRN-000001, ...), and the purchase order's
--     status advances. Either all of it happens or none of it.
--   * You cannot receive more than was ordered. What can still be received is
--     what was ordered minus what CONFIRMED notes already took in, checked again
--     under a lock at confirm, so two people confirming at once cannot over-receive.
--   * Goods are received against an APPROVED (or part-received) order, at the
--     order's branch. An order with goods received can no longer be cancelled; if
--     the rest will never arrive it is CLOSED short, with a reason.
--   * The same supplier invoice cannot be received twice (a classic way to pay a
--     supplier twice): one confirmed note per supplier and invoice reference.
--   * A confirmed note never changes. A mistake is put right with a stock
--     adjustment (for example returned_to_supplier), never by editing the note.
--   * Costs exclude VAT, as on purchase orders. A line may update the product's
--     cost price to this delivery's unit cost ("last cost"); a switch per line
--     leaves it alone.
--   * EVERY change to a product's cost price, from any path (a manual edit, a
--     CSV import, a new product, a delivery), is recorded in an append-only
--     history with the old and new cost, who did it and why, by a trigger.

-- ---------------------------------------------------------------------------
-- Permission
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('purchases.receive', 'Receive goods against purchase orders and confirm them into stock');

select private.grant_permission_to_system_roles('purchases.receive', array['owner', 'manager']);

-- New businesses get the same permission: seed_business_roles lists them by name.
create or replace function private.seed_business_roles(p_business_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_manager uuid;
  v_cashier uuid;
begin
  insert into public.roles (business_id, key, name, is_system)
    values (p_business_id, 'owner', 'Owner', true) returning id into v_owner;
  insert into public.roles (business_id, key, name, is_system)
    values (p_business_id, 'manager', 'Manager', true) returning id into v_manager;
  insert into public.roles (business_id, key, name, is_system)
    values (p_business_id, 'cashier', 'Cashier', true) returning id into v_cashier;

  insert into public.role_permissions (role_id, permission_key)
    select v_owner, key from public.permissions;

  insert into public.role_permissions (role_id, permission_key)
    select v_manager, unnest(array[
      'business.view', 'branches.view', 'employees.view', 'employees.manage',
      'roles.view', 'audit.view',
      'products.view', 'products.view_costs', 'products.manage',
      'inventory.view', 'inventory.adjust',
      'sales.create', 'sales.view', 'sales.discount', 'sales.refund',
      'registers.view', 'registers.manage', 'shifts.operate',
      'purchases.view', 'purchases.manage', 'purchases.approve', 'purchases.receive'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array[
      'business.view', 'branches.view', 'products.view', 'inventory.view',
      'sales.create', 'sales.view',
      'registers.view', 'shifts.operate'
    ]);
end;
$$;

-- ---------------------------------------------------------------------------
-- The stock ledger learns about receipts
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_reason_check;
alter table public.stock_movements add constraint stock_movements_reason_check check (reason in (
  'opening_balance', 'stock_in', 'correction',
  'damaged', 'expired', 'lost', 'returned_to_supplier', 'reversal',
  'transfer_out', 'transfer_in', 'transfer_cancelled', 'stocktake',
  'sale', 'refund', 'purchase_receipt'
));
alter table public.stock_movements drop constraint stock_movements_source_type_check;
alter table public.stock_movements add constraint stock_movements_source_type_check
  check (source_type in ('transfer', 'stocktake', 'sale', 'refund', 'goods_receipt'));

-- ---------------------------------------------------------------------------
-- GRN numbers: the same per-business series table as invoices, credit notes and POs
-- ---------------------------------------------------------------------------
alter table public.invoice_series
  add column grn_prefix text not null default 'GRN' check (grn_prefix ~ '^[A-Z0-9-]{1,10}$'),
  add column next_grn_number bigint not null default 1 check (next_grn_number >= 1);

-- ---------------------------------------------------------------------------
-- Purchase orders can now be part-received, received or closed short
-- ---------------------------------------------------------------------------
alter table public.purchase_orders drop constraint purchase_orders_status_check;
alter table public.purchase_orders add constraint purchase_orders_status_check check (status in (
  'draft', 'submitted', 'approved', 'partially_received', 'received', 'closed', 'cancelled'
));
alter table public.purchase_orders
  add column closed_by uuid,
  add column closed_at timestamptz,
  add column close_reason text check (close_reason is null or char_length(close_reason) <= 200);

-- Replaces the 6a guard with the same rules plus the receiving states. After goods
-- arrive an order can only finish (received) or be closed short; it is never cancelled.
create or replace function private.guard_purchase_order() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Purchase orders are never deleted' using errcode = 'RO001';
  end if;

  if old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception 'A cancelled purchase order cannot be reopened' using errcode = 'RO001';
  end if;
  if old.status in ('received', 'closed') and new.status <> old.status then
    raise exception 'A finished purchase order cannot change' using errcode = 'RO001';
  end if;
  if old.status = 'partially_received' and new.status not in ('partially_received', 'received', 'closed') then
    raise exception 'Once goods have arrived an order can only be finished or closed' using errcode = 'RO001';
  end if;
  if old.status = 'approved'
     and new.status not in ('approved', 'partially_received', 'received', 'cancelled') then
    raise exception 'That change is not allowed for an approved purchase order' using errcode = 'RO001';
  end if;
  if old.status = 'submitted' and new.status not in ('submitted', 'approved', 'draft', 'cancelled') then
    raise exception 'That change is not allowed for a submitted purchase order' using errcode = 'RO001';
  end if;

  -- Once numbered, the number never changes.
  if old.po_number is not null and (new.po_number is distinct from old.po_number
      or new.po_seq is distinct from old.po_seq) then
    raise exception 'A purchase order number never changes' using errcode = 'RO001';
  end if;

  -- Past draft, the order itself is fixed (a decline returns it to draft first).
  if old.status <> 'draft' and (
       new.supplier_id is distinct from old.supplier_id
    or new.branch_id is distinct from old.branch_id
    or new.expected_date is distinct from old.expected_date
    or new.supplier_reference is distinct from old.supplier_reference
    or new.note is distinct from old.note
    or new.total_cents is distinct from old.total_cents
    or new.created_by is distinct from old.created_by
  ) then
    raise exception 'A submitted purchase order cannot be edited' using errcode = 'RO001';
  end if;
  return new;
end;
$$;

-- Cancelling is for orders nothing has arrived against.
create or replace function public.cancel_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_reason text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.manage') then
    raise exception 'You do not have permission to cancel purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status = 'cancelled' then
    raise exception 'This purchase order is already cancelled' using errcode = 'RO003';
  end if;
  -- Once goods have arrived there is something real to account for: finish or close it short.
  if v_po.status in ('partially_received', 'received', 'closed') then
    raise exception 'Goods have already been received against this order, so it cannot be cancelled'
      using errcode = 'RO003';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  -- A draft never reached the supplier, so it needs no explanation; anything sent does.
  if v_po.status <> 'draft' and v_reason is null then
    raise exception 'Say why you are cancelling it' using errcode = 'RO004';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;

  update public.purchase_orders set
    status = 'cancelled', cancelled_by = p_actor, cancelled_at = now(), cancel_reason = v_reason,
    updated_at = now()
  where id = p_po_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.cancelled', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_po.po_number, 'was', v_po.status, 'reason', v_reason));

  return jsonb_build_object('purchaseOrderId', p_po_id, 'status', 'cancelled');
end;
$$;

-- ---------------------------------------------------------------------------
-- Goods-received notes
-- ---------------------------------------------------------------------------
create table public.goods_receipts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  -- Where the goods came in: always the order's branch.
  branch_id uuid not null,
  purchase_order_id uuid not null,
  supplier_id uuid not null,
  -- Null while a draft; taken at confirmation and never changed after.
  grn_number text,
  grn_seq bigint,
  status text not null default 'draft' check (status in ('draft', 'confirmed', 'discarded')),
  supplier_invoice_ref text check (supplier_invoice_ref is null or char_length(supplier_invoice_ref) between 1 and 60),
  -- What the supplier's invoice says it comes to INCLUDING VAT, for reference. The cost
  -- of the goods themselves is on the lines, excluding VAT.
  supplier_invoice_total_cents bigint
    check (supplier_invoice_total_cents is null or supplier_invoice_total_cents between 0 and 9999999999),
  received_on date not null default current_date,
  note text check (note is null or char_length(note) <= 500),
  -- Sum of the line totals, excl. VAT. Set by the database whenever lines are saved.
  total_cost_cents bigint not null default 0 check (total_cost_cents between 0 and 9999999999),
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  discarded_by uuid,
  discarded_at timestamptz,
  unique (id, business_id),
  foreign key (purchase_order_id, business_id) references public.purchase_orders (id, business_id),
  foreign key (supplier_id, business_id) references public.suppliers (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id),
  check ((grn_number is null) = (grn_seq is null)),
  check (status <> 'confirmed' or (grn_number is not null and confirmed_at is not null))
);
create unique index goods_receipts_number_key on public.goods_receipts (business_id, grn_number);
create unique index goods_receipts_seq_key on public.goods_receipts (business_id, grn_seq);
-- One CONFIRMED note per supplier invoice: the same invoice cannot be received twice.
create unique index goods_receipts_invoice_key
  on public.goods_receipts (business_id, supplier_id, lower(supplier_invoice_ref))
  where status = 'confirmed' and supplier_invoice_ref is not null;
create index goods_receipts_order_idx on public.goods_receipts (purchase_order_id);
create index goods_receipts_branch_idx on public.goods_receipts (business_id, branch_id, created_at desc);

create table public.goods_receipt_lines (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  goods_receipt_id uuid not null,
  line_no integer not null check (line_no >= 1),
  purchase_order_line_id uuid not null references public.purchase_order_lines (id),
  variant_id uuid not null,
  -- What it was called when received, so history survives later renames.
  description text not null,
  sku text not null,
  unit text not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  -- The ACTUAL unit cost on this delivery, in cents EXCLUDING VAT (it can differ from the order).
  unit_cost_cents bigint not null check (unit_cost_cents between 0 and 9999999999),
  line_total_cents bigint not null check (line_total_cents between 0 and 9999999999),
  -- Whether confirming sets the product's cost price to this unit cost.
  update_cost boolean not null default true,
  unique (goods_receipt_id, line_no),
  unique (goods_receipt_id, purchase_order_line_id),
  foreign key (goods_receipt_id, business_id) references public.goods_receipts (id, business_id),
  foreign key (variant_id, business_id) references public.product_variants (id, business_id)
);
create index goods_receipt_lines_order_line_idx on public.goods_receipt_lines (purchase_order_line_id);
create index goods_receipt_lines_variant_idx on public.goods_receipt_lines (variant_id);

-- A note moves draft -> confirmed or discarded, once, and never changes after. Never deleted.
create function private.guard_goods_receipt() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Goods-received notes are never deleted' using errcode = 'RO001';
  end if;
  if old.status <> 'draft' then
    raise exception 'A confirmed or discarded goods-received note cannot change' using errcode = 'RO001';
  end if;
  if old.grn_number is not null and new.grn_number is distinct from old.grn_number then
    raise exception 'A goods-received note number never changes' using errcode = 'RO001';
  end if;
  return new;
end;
$$;
create trigger goods_receipts_guard before update or delete on public.goods_receipts
  for each row execute function private.guard_goods_receipt();

-- Lines can change only while their note is a draft.
create function private.guard_goods_receipt_line() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
begin
  select status into v_status from public.goods_receipts
    where id = coalesce(new.goods_receipt_id, old.goods_receipt_id);
  if v_status is distinct from 'draft' then
    raise exception 'The lines of a confirmed goods-received note cannot be changed' using errcode = 'RO001';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger goods_receipt_lines_guard before insert or update or delete on public.goods_receipt_lines
  for each row execute function private.guard_goods_receipt_line();

-- ---------------------------------------------------------------------------
-- Cost-price history: every change, from any path
-- ---------------------------------------------------------------------------
create table public.variant_cost_history (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  variant_id uuid not null,
  -- Null for the first cost on record.
  old_cost_cents bigint,
  new_cost_cents bigint not null,
  -- initial: the first cost recorded. manual: edited by hand or imported. purchase: a delivery.
  source text not null check (source in ('initial', 'manual', 'purchase')),
  goods_receipt_id uuid,
  changed_by uuid,
  created_at timestamptz not null default now(),
  foreign key (variant_id, business_id) references public.product_variants (id, business_id),
  foreign key (goods_receipt_id, business_id) references public.goods_receipts (id, business_id)
);
create index variant_cost_history_variant_idx
  on public.variant_cost_history (variant_id, created_at desc);

-- Where cost history began: each product's current cost, dated when it was last set.
insert into public.variant_cost_history (business_id, variant_id, old_cost_cents, new_cost_cents, source, created_at)
  select business_id, variant_id, null, cost_price_cents, 'initial', updated_at
  from public.variant_costs;

create trigger variant_cost_history_immutable before update or delete on public.variant_cost_history
  for each row execute function private.forbid_mutation();

-- The functions that change a cost say who and why through transaction-local settings
-- (they vanish at the end of the transaction); the trigger reads them. Anything that
-- sets no reason is a manual change (or, for a new row, the first cost).
create function private.record_cost_change() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source text := nullif(current_setting('retailos.cost_source', true), '');
  v_actor uuid := nullif(current_setting('retailos.cost_actor', true), '')::uuid;
  v_grn uuid := nullif(current_setting('retailos.cost_grn', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    insert into public.variant_cost_history (
      business_id, variant_id, old_cost_cents, new_cost_cents, source, goods_receipt_id, changed_by
    ) values (
      new.business_id, new.variant_id, null, new.cost_price_cents,
      coalesce(v_source, 'initial'), v_grn, v_actor
    );
  elsif new.cost_price_cents is distinct from old.cost_price_cents then
    insert into public.variant_cost_history (
      business_id, variant_id, old_cost_cents, new_cost_cents, source, goods_receipt_id, changed_by
    ) values (
      new.business_id, new.variant_id, old.cost_price_cents, new.cost_price_cents,
      coalesce(v_source, 'manual'), v_grn, v_actor
    );
  end if;
  return null;
end;
$$;
create trigger variant_costs_history after insert or update on public.variant_costs
  for each row execute function private.record_cost_change();

-- The functions that write a cost now say who is writing it (the history trigger reads it).
-- Each is its original body with that one line added.
create or replace function public.create_product(
  p_actor uuid,
  p_business_id uuid,
  p_name text,
  p_description text,
  p_category_id uuid,
  p_tax_category_id uuid,
  p_unit text,
  p_track_stock boolean,
  p_sku text,
  p_variant_name text,
  p_selling_price_cents bigint,
  p_cost_price_cents bigint,
  p_barcodes text[]
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid;
  v_variant uuid;
  v_code text;
  v_constraint text;
begin
  -- Tell the cost-history trigger who is changing a cost.
  perform set_config('retailos.cost_actor', p_actor::text, true);
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  if cardinality(coalesce(p_barcodes, '{}'::text[])) > 20 then
    raise exception 'a variant can have at most 20 barcodes' using errcode = 'RO004';
  end if;

  insert into public.products
    (business_id, name, description, category_id, tax_category_id, unit, track_stock, created_by)
    values (p_business_id, btrim(p_name), nullif(btrim(p_description), ''), p_category_id,
            p_tax_category_id, p_unit, p_track_stock, p_actor)
    returning id into v_product;

  insert into public.product_variants
    (business_id, product_id, name, sku, selling_price_cents, is_default)
    values (p_business_id, v_product, btrim(coalesce(p_variant_name, '')), btrim(p_sku),
            p_selling_price_cents, true)
    returning id into v_variant;

  insert into public.variant_costs (variant_id, business_id, cost_price_cents)
    values (v_variant, p_business_id, coalesce(p_cost_price_cents, 0));

  foreach v_code in array coalesce(p_barcodes, '{}'::text[]) loop
    insert into public.barcodes (business_id, variant_id, code)
      values (p_business_id, v_variant, btrim(v_code));
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'product.created', 'product', v_product::text,
            jsonb_build_object('name', btrim(p_name), 'sku', btrim(p_sku),
                               'selling_price_cents', p_selling_price_cents));

  return jsonb_build_object('product_id', v_product, 'variant_id', v_variant);
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

create or replace function public.add_variant(
  p_actor uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_name text,
  p_sku text,
  p_selling_price_cents bigint,
  p_cost_price_cents bigint,
  p_barcodes text[]
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_variant uuid;
  v_code text;
  v_constraint text;
  v_count integer;
begin
  -- Tell the cost-history trigger who is changing a cost.
  perform set_config('retailos.cost_actor', p_actor::text, true);
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  perform 1 from public.products where id = p_product_id and business_id = p_business_id for update;
  if not found then
    raise exception 'product not found' using errcode = 'RO002';
  end if;
  select count(*) into v_count from public.product_variants where product_id = p_product_id;
  if v_count >= 100 then
    raise exception 'a product can have at most 100 variants' using errcode = 'RO004';
  end if;
  if cardinality(coalesce(p_barcodes, '{}'::text[])) > 20 then
    raise exception 'a variant can have at most 20 barcodes' using errcode = 'RO004';
  end if;

  insert into public.product_variants
    (business_id, product_id, name, sku, selling_price_cents, is_default)
    values (p_business_id, p_product_id, btrim(coalesce(p_name, '')), btrim(p_sku),
            p_selling_price_cents, false)
    returning id into v_variant;
  insert into public.variant_costs (variant_id, business_id, cost_price_cents)
    values (v_variant, p_business_id, coalesce(p_cost_price_cents, 0));
  foreach v_code in array coalesce(p_barcodes, '{}'::text[]) loop
    insert into public.barcodes (business_id, variant_id, code)
      values (p_business_id, v_variant, btrim(v_code));
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'variant.created', 'variant', v_variant::text,
            jsonb_build_object('product_id', p_product_id, 'sku', btrim(p_sku),
                               'selling_price_cents', p_selling_price_cents));
  return v_variant;
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

create or replace function public.update_variant(
  p_actor uuid,
  p_business_id uuid,
  p_variant_id uuid,
  p_patch jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.product_variants%rowtype;
  v_old_cost bigint;
  v_new_price bigint;
  v_new_cost bigint;
  v_constraint text;
  v_meta jsonb := '{}'::jsonb;
begin
  -- Tell the cost-history trigger who is changing a cost.
  perform set_config('retailos.cost_actor', p_actor::text, true);
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  -- You cannot change a figure you are not allowed to see.
  if p_patch ? 'cost_price_cents'
     and not private.user_has_permission(p_actor, p_business_id, 'products.view_costs') then
    raise exception 'you are not allowed to change cost prices' using errcode = 'RO001';
  end if;

  select * into v_old from public.product_variants
    where id = p_variant_id and business_id = p_business_id for update;
  if not found then
    raise exception 'variant not found' using errcode = 'RO002';
  end if;
  select cost_price_cents into v_old_cost from public.variant_costs where variant_id = p_variant_id;

  update public.product_variants set
    name = case when p_patch ? 'name' then btrim(coalesce(p_patch ->> 'name', '')) else name end,
    sku = case when p_patch ? 'sku' then btrim(p_patch ->> 'sku') else sku end,
    selling_price_cents = case when p_patch ? 'selling_price_cents'
      then (p_patch ->> 'selling_price_cents')::bigint else selling_price_cents end,
    is_active = case when p_patch ? 'is_active'
      then (p_patch ->> 'is_active')::boolean else is_active end
  where id = p_variant_id
  returning selling_price_cents into v_new_price;

  if p_patch ? 'cost_price_cents' then
    v_new_cost := (p_patch ->> 'cost_price_cents')::bigint;
    insert into public.variant_costs (variant_id, business_id, cost_price_cents)
      values (p_variant_id, p_business_id, v_new_cost)
      on conflict (variant_id) do update
        set cost_price_cents = excluded.cost_price_cents, updated_at = now();
  end if;

  if v_new_price is distinct from v_old.selling_price_cents then
    v_meta := v_meta || jsonb_build_object('price_from', v_old.selling_price_cents, 'price_to', v_new_price);
  end if;
  if v_new_cost is not null and v_new_cost is distinct from v_old_cost then
    v_meta := v_meta || jsonb_build_object('cost_from', v_old_cost, 'cost_to', v_new_cost);
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'variant.updated', 'variant', p_variant_id::text,
            v_meta || jsonb_build_object(
              'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(p_patch) k)));
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.goods_receipts enable row level security;
alter table public.goods_receipt_lines enable row level security;
alter table public.variant_cost_history enable row level security;

create policy goods_receipts_select on public.goods_receipts
  for select to authenticated using (
    private.has_permission(business_id, 'purchases.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy goods_receipt_lines_select on public.goods_receipt_lines
  for select to authenticated using (
    exists (select 1 from public.goods_receipts g where g.id = goods_receipt_id)
  );
-- Costs are sensitive: the same permission that guards cost prices guards their history.
create policy variant_cost_history_select on public.variant_cost_history
  for select to authenticated using (private.has_permission(business_id, 'products.view_costs'));

grant select on public.goods_receipts, public.goods_receipt_lines, public.variant_cost_history
  to authenticated;
grant all on public.goods_receipts, public.goods_receipt_lines, public.variant_cost_history
  to service_role;
revoke delete, truncate on public.goods_receipts from service_role;
revoke update, delete, truncate on public.variant_cost_history from service_role;

-- ---------------------------------------------------------------------------
-- save_goods_receipt: create a draft note, or replace a draft's details and lines
-- ---------------------------------------------------------------------------
-- p_lines: [{"lineNo": 1, "quantity": 12, "unitCostCents": 4500, "updateCost": true}, ...]
--          lineNo is the line on the purchase order; unitCostCents defaults to the order's cost.
create function public.save_goods_receipt(
  p_actor uuid,
  p_business_id uuid,
  p_grn_id uuid,
  p_version integer,
  p_po_id uuid,
  p_invoice_ref text,
  p_invoice_total bigint,
  p_received_on date,
  p_note text,
  p_lines jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grn public.goods_receipts;
  v_po public.purchase_orders;
  v_id uuid;
  v_line jsonb;
  v_n integer;
  v_i integer := 0;
  v_line_no integer;
  v_qty numeric;
  v_cost bigint;
  v_update boolean;
  v_pol public.purchase_order_lines;
  v_received numeric;
  v_line_total bigint;
  v_total bigint := 0;
  v_seen integer[] := '{}';
  v_ref text;
  v_note text;
  v_version integer;
  v_dup text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.receive') then
    raise exception 'You do not have permission to receive goods' using errcode = 'RO001';
  end if;

  if p_grn_id is not null then
    select * into v_grn from public.goods_receipts
      where id = p_grn_id and business_id = p_business_id
      for update;
    if not found then
      raise exception 'Goods-received note not found' using errcode = 'RO002';
    end if;
    if v_grn.status <> 'draft' then
      raise exception 'Only a draft goods-received note can be edited' using errcode = 'RO003';
    end if;
    if p_version is distinct from v_grn.version then
      raise exception 'Someone else changed this note. Reload it and try again.' using errcode = 'RO003';
    end if;
    select * into v_po from public.purchase_orders
      where id = v_grn.purchase_order_id and business_id = p_business_id;
  else
    select * into v_po from public.purchase_orders
      where id = p_po_id and business_id = p_business_id;
  end if;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status not in ('approved', 'partially_received') then
    raise exception 'Goods can only be received against an approved purchase order' using errcode = 'RO003';
  end if;

  v_ref := nullif(btrim(p_invoice_ref), '');
  v_note := nullif(btrim(p_note), '');
  if v_ref is not null and char_length(v_ref) > 60 then
    raise exception 'The invoice reference is too long (60 characters at most)' using errcode = 'RO004';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;
  if p_invoice_total is not null and (p_invoice_total < 0 or p_invoice_total > 9999999999) then
    raise exception 'The invoice total is not valid' using errcode = 'RO004';
  end if;
  if p_received_on is not null and (p_received_on > current_date + 1 or p_received_on < current_date - 365) then
    raise exception 'The date received is not valid' using errcode = 'RO004';
  end if;

  -- An early, friendly warning; the unique index decides at confirmation.
  if v_ref is not null then
    select g.grn_number into v_dup from public.goods_receipts g
      where g.business_id = p_business_id and g.supplier_id = v_po.supplier_id
        and g.status = 'confirmed' and lower(g.supplier_invoice_ref) = lower(v_ref)
        and g.id is distinct from p_grn_id
      limit 1;
    if found then
      raise exception 'Invoice % from this supplier was already received (%)', v_ref, v_dup using errcode = 'RO003';
    end if;
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Enter what arrived' using errcode = 'RO004';
  end if;
  v_n := jsonb_array_length(p_lines);
  if v_n < 1 or v_n > 100 then
    raise exception 'A goods-received note needs between 1 and 100 lines' using errcode = 'RO004';
  end if;

  if p_grn_id is null then
    insert into public.goods_receipts (
      business_id, branch_id, purchase_order_id, supplier_id, supplier_invoice_ref,
      supplier_invoice_total_cents, received_on, note, created_by
    ) values (
      p_business_id, v_po.branch_id, v_po.id, v_po.supplier_id, v_ref,
      p_invoice_total, coalesce(p_received_on, current_date), v_note, p_actor
    ) returning id, version into v_id, v_version;
  else
    v_id := p_grn_id;
    delete from public.goods_receipt_lines where goods_receipt_id = v_id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_i := v_i + 1;
    if jsonb_typeof(v_line -> 'lineNo') is distinct from 'number'
       or (v_line ->> 'lineNo')::numeric <> trunc((v_line ->> 'lineNo')::numeric) then
      raise exception 'One of the lines is not valid' using errcode = 'RO004';
    end if;
    v_line_no := (v_line ->> 'lineNo')::integer;
    if v_line_no = any (v_seen) then
      raise exception 'The same line is on the note twice. Change its quantity instead.' using errcode = 'RO004';
    end if;
    v_seen := v_seen || v_line_no;

    if jsonb_typeof(v_line -> 'quantity') is distinct from 'number' then
      raise exception 'Enter a quantity for every line' using errcode = 'RO004';
    end if;
    v_qty := (v_line ->> 'quantity')::numeric;
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty, 3) then
      raise exception 'Quantities must be above zero, with at most 3 decimals' using errcode = 'RO004';
    end if;
    if v_line ? 'updateCost' and jsonb_typeof(v_line -> 'updateCost') is distinct from 'boolean' then
      raise exception 'Say whether to update the cost price' using errcode = 'RO004';
    end if;
    v_update := coalesce((v_line ->> 'updateCost')::boolean, true);

    select * into v_pol from public.purchase_order_lines
      where purchase_order_id = v_po.id and business_id = p_business_id and line_no = v_line_no;
    if not found then
      raise exception 'That line is not on this purchase order' using errcode = 'RO002';
    end if;

    if v_line ? 'unitCostCents' and jsonb_typeof(v_line -> 'unitCostCents') is not distinct from 'number' then
      if (v_line ->> 'unitCostCents')::numeric <> trunc((v_line ->> 'unitCostCents')::numeric)
         or (v_line ->> 'unitCostCents')::numeric < 0
         or (v_line ->> 'unitCostCents')::numeric > 9999999999 then
        raise exception 'Enter the unit cost as whole cents' using errcode = 'RO004';
      end if;
      v_cost := (v_line ->> 'unitCostCents')::bigint;
    elsif v_line ? 'unitCostCents' and jsonb_typeof(v_line -> 'unitCostCents') <> 'null' then
      raise exception 'Enter the unit cost as whole cents' using errcode = 'RO004';
    else
      v_cost := v_pol.unit_cost_cents;
    end if;

    -- Nothing past what was ordered, counting what confirmed notes already took in.
    select coalesce(sum(l.quantity), 0) into v_received
      from public.goods_receipt_lines l
      join public.goods_receipts g on g.id = l.goods_receipt_id
      where l.purchase_order_line_id = v_pol.id and g.status = 'confirmed';
    if v_qty > v_pol.quantity - v_received then
      raise exception 'Only % of % can still be received', trim_scale(v_pol.quantity - v_received), v_pol.description
        using errcode = 'RO003';
    end if;

    v_line_total := round(v_cost * v_qty)::bigint;
    v_total := v_total + v_line_total;
    if v_total > 9999999999 then
      raise exception 'The goods-received note is too large' using errcode = 'RO004';
    end if;

    insert into public.goods_receipt_lines (
      business_id, goods_receipt_id, line_no, purchase_order_line_id, variant_id, description, sku, unit,
      quantity, unit_cost_cents, line_total_cents, update_cost
    ) values (
      p_business_id, v_id, v_i, v_pol.id, v_pol.variant_id, v_pol.description, v_pol.sku, v_pol.unit,
      v_qty, v_cost, v_line_total, v_update
    );
  end loop;

  if p_grn_id is not null then
    update public.goods_receipts set
      supplier_invoice_ref = v_ref, supplier_invoice_total_cents = p_invoice_total,
      received_on = coalesce(p_received_on, received_on), note = v_note, total_cost_cents = v_total,
      version = version + 1, updated_at = now()
    where id = v_id
    returning version into v_version;
  else
    update public.goods_receipts set total_cost_cents = v_total where id = v_id;
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'goods_receipt.saved', 'goods_receipt', v_id::text,
            jsonb_build_object('created', p_grn_id is null, 'po_number', v_po.po_number,
                               'lines', v_n, 'total_cost_cents', v_total));

  return jsonb_build_object('goodsReceiptId', v_id, 'version', v_version, 'totalCostCents', v_total);
exception when unique_violation then
  raise exception 'That goods-received note could not be saved: it clashes with another' using errcode = 'RO003';
end;
$$;

revoke all on function public.save_goods_receipt(uuid, uuid, uuid, integer, uuid, text, bigint, date, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_goods_receipt(uuid, uuid, uuid, integer, uuid, text, bigint, date, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- confirm_goods_receipt: the moment stock moves
-- ---------------------------------------------------------------------------
create function public.confirm_goods_receipt(
  p_actor uuid,
  p_business_id uuid,
  p_grn_id uuid,
  p_version integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grn public.goods_receipts;
  v_po public.purchase_orders;
  v_line record;
  v_pol record;
  v_received numeric;
  v_prefix text;
  v_seq bigint;
  v_number text;
  v_current bigint;
  v_costs integer := 0;
  v_lines integer := 0;
  v_complete boolean;
  v_status text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.receive') then
    raise exception 'You do not have permission to receive goods' using errcode = 'RO001';
  end if;

  -- Lock the ORDER first, then the note, so two confirmations for one order take turns.
  select * into v_grn from public.goods_receipts where id = p_grn_id and business_id = p_business_id;
  if not found then
    raise exception 'Goods-received note not found' using errcode = 'RO002';
  end if;
  select * into v_po from public.purchase_orders
    where id = v_grn.purchase_order_id and business_id = p_business_id
    for update;
  select * into v_grn from public.goods_receipts
    where id = p_grn_id and business_id = p_business_id
    for update;
  perform private.assert_branch_usable(p_actor, p_business_id, v_grn.branch_id, true);
  if v_grn.status <> 'draft' then
    raise exception 'This goods-received note was already %', case v_grn.status when 'confirmed' then 'confirmed' else 'discarded' end
      using errcode = 'RO003';
  end if;
  if p_version is distinct from v_grn.version then
    raise exception 'Someone else changed this note. Reload it and try again.' using errcode = 'RO003';
  end if;
  if v_po.status not in ('approved', 'partially_received') then
    raise exception 'Goods can only be received against an approved purchase order' using errcode = 'RO003';
  end if;
  if not exists (select 1 from public.goods_receipt_lines where goods_receipt_id = p_grn_id) then
    raise exception 'The note has no lines' using errcode = 'RO003';
  end if;

  -- Authoritative over-receipt check, with the order locked: confirmed notes only.
  for v_line in
    select l.*, pol.quantity as ordered, pol.description as po_description
      from public.goods_receipt_lines l
      join public.purchase_order_lines pol on pol.id = l.purchase_order_line_id
      where l.goods_receipt_id = p_grn_id
  loop
    select coalesce(sum(x.quantity), 0) into v_received
      from public.goods_receipt_lines x
      join public.goods_receipts g on g.id = x.goods_receipt_id
      where x.purchase_order_line_id = v_line.purchase_order_line_id and g.status = 'confirmed';
    if v_line.quantity > v_line.ordered - v_received then
      raise exception 'Only % of % can still be received', trim_scale(v_line.ordered - v_received), v_line.po_description
        using errcode = 'RO003';
    end if;
  end loop;

  -- The number is taken now, inside this transaction (gap-free).
  insert into public.invoice_series (business_id) values (p_business_id)
    on conflict (business_id) do nothing;
  update public.invoice_series set next_grn_number = next_grn_number + 1
    where business_id = p_business_id
    returning grn_prefix, next_grn_number - 1 into v_prefix, v_seq;
  v_number := v_prefix || '-' || lpad(v_seq::text, 6, '0');

  -- Stock in, in a fixed order so two confirmations cannot deadlock; then costs.
  for v_line in
    select * from public.goods_receipt_lines where goods_receipt_id = p_grn_id order by variant_id
  loop
    perform private.assert_trackable_variant(p_business_id, v_line.variant_id);
    perform private.apply_stock_movement(
      p_actor, p_business_id, v_grn.branch_id, v_line.variant_id, v_line.quantity,
      'purchase_receipt', v_number, null, 'goods_receipt', p_grn_id, true
    );
    v_lines := v_lines + 1;

    if v_line.update_cost then
      select cost_price_cents into v_current from public.variant_costs where variant_id = v_line.variant_id;
      if v_current is distinct from v_line.unit_cost_cents then
        -- The trigger reads these to record who changed the cost, and why.
        perform set_config('retailos.cost_source', 'purchase', true);
        perform set_config('retailos.cost_actor', p_actor::text, true);
        perform set_config('retailos.cost_grn', p_grn_id::text, true);
        insert into public.variant_costs (variant_id, business_id, cost_price_cents)
          values (v_line.variant_id, p_business_id, v_line.unit_cost_cents)
          on conflict (variant_id) do update
            set cost_price_cents = excluded.cost_price_cents, updated_at = now();
        perform set_config('retailos.cost_source', '', true);
        perform set_config('retailos.cost_actor', '', true);
        perform set_config('retailos.cost_grn', '', true);
        v_costs := v_costs + 1;
      end if;
    end if;
  end loop;

  begin
    update public.goods_receipts set
      status = 'confirmed', grn_number = v_number, grn_seq = v_seq,
      confirmed_by = p_actor, confirmed_at = now(), updated_at = now()
    where id = p_grn_id;
  exception when unique_violation then
    raise exception 'Invoice % from this supplier was already received', v_grn.supplier_invoice_ref
      using errcode = 'RO003';
  end;

  -- The order is complete when every line has been received in full.
  select bool_and(pol.quantity <= coalesce(r.received, 0)) into v_complete
    from public.purchase_order_lines pol
    left join (
      select x.purchase_order_line_id, sum(x.quantity) as received
      from public.goods_receipt_lines x
      join public.goods_receipts g on g.id = x.goods_receipt_id
      where g.status = 'confirmed'
      group by x.purchase_order_line_id
    ) r on r.purchase_order_line_id = pol.id
    where pol.purchase_order_id = v_po.id;
  v_status := case when v_complete then 'received' else 'partially_received' end;
  update public.purchase_orders set status = v_status, updated_at = now() where id = v_po.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'goods_receipt.confirmed', 'goods_receipt', p_grn_id::text,
            jsonb_build_object('grn_number', v_number, 'po_number', v_po.po_number,
                               'branch_id', v_grn.branch_id, 'lines', v_lines,
                               'total_cost_cents', v_grn.total_cost_cents,
                               'costs_updated', v_costs, 'order_status', v_status,
                               'supplier_invoice_ref', v_grn.supplier_invoice_ref));

  return jsonb_build_object(
    'goodsReceiptId', p_grn_id,
    'grnNumber', v_number,
    'orderStatus', v_status,
    'linesReceived', v_lines,
    'costsUpdated', v_costs
  );
end;
$$;

revoke all on function public.confirm_goods_receipt(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.confirm_goods_receipt(uuid, uuid, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- discard_goods_receipt: throw away a draft count
-- ---------------------------------------------------------------------------
create function public.discard_goods_receipt(
  p_actor uuid,
  p_business_id uuid,
  p_grn_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grn public.goods_receipts;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.receive') then
    raise exception 'You do not have permission to receive goods' using errcode = 'RO001';
  end if;
  select * into v_grn from public.goods_receipts
    where id = p_grn_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Goods-received note not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_grn.branch_id, true);
  if v_grn.status <> 'draft' then
    raise exception 'Only a draft goods-received note can be discarded' using errcode = 'RO003';
  end if;

  update public.goods_receipts set
    status = 'discarded', discarded_by = p_actor, discarded_at = now(), updated_at = now()
  where id = p_grn_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'goods_receipt.discarded', 'goods_receipt', p_grn_id::text,
            jsonb_build_object('purchase_order_id', v_grn.purchase_order_id));

  return jsonb_build_object('goodsReceiptId', p_grn_id, 'status', 'discarded');
end;
$$;

revoke all on function public.discard_goods_receipt(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.discard_goods_receipt(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- close_purchase_order: the rest of a part-received order will never arrive
-- ---------------------------------------------------------------------------
create function public.close_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_reason text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.manage') then
    raise exception 'You do not have permission to close purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status <> 'partially_received' then
    raise exception 'Only an order that has been part-received can be closed short' using errcode = 'RO003';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if v_reason is null then
    raise exception 'Say why the rest is not coming' using errcode = 'RO004';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;

  update public.purchase_orders set
    status = 'closed', closed_by = p_actor, closed_at = now(), close_reason = v_reason, updated_at = now()
  where id = p_po_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.closed', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_po.po_number, 'reason', v_reason));

  return jsonb_build_object('purchaseOrderId', p_po_id, 'status', 'closed');
end;
$$;

revoke all on function public.close_purchase_order(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.close_purchase_order(uuid, uuid, uuid, text) to service_role;
