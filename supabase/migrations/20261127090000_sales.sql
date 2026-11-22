-- Phase 4a: checkout. Sales, their lines, payments, invoice numbers and the
-- stock effect, all created by ONE atomic function.
--
-- Rules this migration enforces:
--   * The database is the authority. create_sale reads prices, VAT rates and
--     stock itself, inside the transaction; the browser only says WHAT is being
--     sold and how it is paid. Nothing the browser sends about prices, VAT or
--     totals is trusted or even accepted.
--   * A completed sale is immutable: no update, no delete, for anyone. Mistakes
--     are fixed by refunds (a later phase), never by editing a sale.
--   * Each sale keeps a snapshot of what it sold (description, SKU, price, VAT
--     rate and treatment), so history never changes when the catalogue does.
--   * Invoice numbers are sequential per business and gap-free: the number is
--     taken inside the same transaction as the sale, so a failed sale uses none.
--   * Sending the same sale twice (a retry, a double click, a flaky network)
--     returns the first sale instead of charging twice. This is the foundation
--     the offline queue in a later phase builds on.
--   * Selling more than the system counts is allowed: stock may go negative and
--     the response says so, so it can be corrected (owner's decision).
--   * Cash is rounded to the nearest 5 cents when the whole sale is paid in
--     cash; the rounding is stored on the sale so the books still reconcile.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('sales.create', 'Ring up sales at the till'),
  ('sales.view', 'View completed sales and receipts for branches you can access'),
  ('sales.discount', 'Give discounts at the till'),
  ('sales.refund', 'Refund completed sales');

select private.grant_permission_to_system_roles('sales.create', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('sales.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('sales.discount', array['owner', 'manager']);
select private.grant_permission_to_system_roles('sales.refund', array['owner', 'manager']);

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
      'sales.create', 'sales.view', 'sales.discount', 'sales.refund'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array[
      'business.view', 'branches.view', 'products.view', 'inventory.view',
      'sales.create', 'sales.view'
    ]);
end;
$$;

-- ---------------------------------------------------------------------------
-- The stock ledger learns about sales (and the refunds that come later)
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_reason_check;
alter table public.stock_movements add constraint stock_movements_reason_check check (reason in (
  'opening_balance', 'stock_in', 'correction',
  'damaged', 'expired', 'lost', 'returned_to_supplier', 'reversal',
  'transfer_out', 'transfer_in', 'transfer_cancelled', 'stocktake',
  'sale', 'refund'
));
alter table public.stock_movements drop constraint stock_movements_source_type_check;
alter table public.stock_movements add constraint stock_movements_source_type_check
  check (source_type in ('transfer', 'stocktake', 'sale', 'refund'));

-- Same as before, but a sale may take stock below zero (the till never refuses
-- a customer over a stale count). Manual adjustments and transfers still pass
-- false through the older signatures and are refused.
create function private.apply_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_delta numeric,
  p_reason text,
  p_note text,
  p_reverses uuid,
  p_source_type text,
  p_source_id uuid,
  p_allow_negative boolean
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quantity numeric(14, 3);
  v_after numeric(14, 3);
  v_cost bigint;
  v_id uuid;
begin
  insert into public.stock_levels (business_id, branch_id, variant_id)
    values (p_business_id, p_branch_id, p_variant_id)
    on conflict (branch_id, variant_id) do nothing;

  select quantity into v_quantity
    from public.stock_levels
    where branch_id = p_branch_id and variant_id = p_variant_id
    for update;

  v_after := v_quantity + p_delta;
  if v_after < 0 and not p_allow_negative then
    raise exception 'Only % in stock here, so % cannot be removed',
      trim_scale(v_quantity), trim_scale(abs(p_delta)) using errcode = 'RO003';
  end if;

  select cost_price_cents into v_cost from public.variant_costs where variant_id = p_variant_id;

  update public.stock_levels
    set quantity = v_after, version = version + 1, updated_at = now()
    where branch_id = p_branch_id and variant_id = p_variant_id;

  insert into public.stock_movements (
    business_id, branch_id, variant_id, quantity_delta, quantity_after, reason, note,
    reverses_movement_id, unit_cost_cents, actor_user_id, source_type, source_id
  ) values (
    p_business_id, p_branch_id, p_variant_id, p_delta, v_after, p_reason, nullif(btrim(p_note), ''),
    p_reverses, v_cost, p_actor, p_source_type, p_source_id
  ) returning id into v_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock.' || p_reason, 'stock_movement', v_id::text,
            jsonb_build_object('branch_id', p_branch_id, 'variant_id', p_variant_id,
                               'delta', p_delta, 'after', v_after));

  return jsonb_build_object('movement_id', v_id, 'quantity_after', v_after);
end;
$$;

-- The 10-argument version (transfers, stocktakes) now delegates, never allowing negatives.
create or replace function private.apply_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_delta numeric,
  p_reason text,
  p_note text,
  p_reverses uuid,
  p_source_type text,
  p_source_id uuid
) returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.apply_stock_movement(
    p_actor, p_business_id, p_branch_id, p_variant_id, p_delta, p_reason, p_note, p_reverses,
    p_source_type, p_source_id, false
  );
$$;

revoke all on function private.apply_stock_movement(uuid, uuid, uuid, uuid, numeric, text, text, uuid, text, uuid, boolean)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Money helpers (integer cents throughout; no floating point)
-- ---------------------------------------------------------------------------

-- The VAT contained in a VAT-inclusive amount, rounded half up:
--   round(inclusive * rate / (10000 + rate)) with the rate in basis points.
create function private.vat_portion(p_inclusive bigint, p_rate_bps integer) returns bigint
language sql
immutable
set search_path = ''
as $$
  select ((2 * p_inclusive * p_rate_bps) + (10000 + p_rate_bps)) / (2 * (10000 + p_rate_bps));
$$;

-- Round a cash total to the nearest 5 cents (1, 2 -> down; 3, 4 -> up).
create function private.round_to_5_cents(p_cents bigint) returns bigint
language sql
immutable
set search_path = ''
as $$
  select ((p_cents + 2) / 5) * 5;
$$;

-- The VAT rate in force today, in the business's own time zone. Null if none.
create function private.current_rate_bps(p_business_id uuid, p_tax_category_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select r.rate_bps
  from public.tax_rates r
  join public.businesses b on b.id = r.business_id
  where r.business_id = p_business_id
    and r.tax_category_id = p_tax_category_id
    and r.effective_from <= (now() at time zone b.timezone)::date
  order by r.effective_from desc
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- One numbered series per business. Backend only: no browser access at all.
create table public.invoice_series (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  prefix text not null default 'INV' check (prefix ~ '^[A-Z0-9-]{1,10}$'),
  next_number bigint not null default 1 check (next_number >= 1)
);

create table public.sales (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  invoice_number text not null,
  invoice_seq bigint not null,
  cashier_user_id uuid not null,
  status text not null default 'completed' check (status = 'completed'),
  item_count integer not null check (item_count > 0),
  -- All amounts are VAT-inclusive cents.
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  vat_cents bigint not null check (vat_cents >= 0),
  -- Cash rounding to 5 cents (may be negative); amount_due = total + rounding.
  rounding_cents integer not null default 0 check (rounding_cents between -2 and 2),
  amount_due_cents bigint not null check (amount_due_cents >= 0),
  change_cents bigint not null default 0 check (change_cents >= 0),
  discount_reason text check (discount_reason is null or char_length(discount_reason) <= 200),
  note text check (note is null or char_length(note) <= 500),
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$'),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  check (amount_due_cents = total_cents + rounding_cents),
  foreign key (branch_id, business_id) references public.branches (id, business_id)
);
create unique index sales_invoice_number_key on public.sales (business_id, invoice_number);
create unique index sales_invoice_seq_key on public.sales (business_id, invoice_seq);
create unique index sales_idempotency_key on public.sales (business_id, idempotency_key);
create index sales_branch_idx on public.sales (business_id, branch_id, created_at desc);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  sale_id uuid not null,
  line_no integer not null check (line_no >= 1),
  variant_id uuid not null,
  -- What was sold, as it was at the time.
  description text not null,
  sku text not null,
  unit text not null,
  tax_category_name text not null,
  tax_treatment text not null check (tax_treatment in ('standard', 'zero_rated', 'exempt')),
  vat_rate_bps integer not null check (vat_rate_bps between 0 and 10000),
  quantity numeric(14, 3) not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  gross_cents bigint not null check (gross_cents >= 0),
  -- This line's discount, including its share of any whole-sale discount.
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  vat_cents bigint not null check (vat_cents >= 0),
  tracks_stock boolean not null,
  unique (sale_id, line_no),
  unique (sale_id, variant_id),
  check (total_cents = gross_cents - discount_cents),
  foreign key (sale_id, business_id) references public.sales (id, business_id),
  foreign key (variant_id, business_id) references public.product_variants (id, business_id)
);
create index sale_items_sale_idx on public.sale_items (sale_id);
create index sale_items_variant_idx on public.sale_items (variant_id);

-- What each line cost, kept apart so it needs the cost permission (as variant_costs does).
create table public.sale_item_costs (
  sale_item_id uuid primary key references public.sale_items (id),
  business_id uuid not null,
  unit_cost_cents bigint not null check (unit_cost_cents >= 0)
);

create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  sale_id uuid not null,
  method text not null check (method in ('cash', 'card')),
  -- The part of the amount due this payment covers.
  amount_cents bigint not null check (amount_cents >= 0),
  -- Cash only: what was handed over and what went back.
  tendered_cents bigint check (tendered_cents is null or tendered_cents >= 0),
  change_cents bigint check (change_cents is null or change_cents >= 0),
  -- Card only: the terminal's confirmation. We never claim a card payment
  -- succeeded without it, and never store card numbers.
  reference text check (reference is null or char_length(reference) between 1 and 100),
  created_at timestamptz not null default now(),
  check (method = 'cash' or reference is not null),
  check (method = 'card' or (tendered_cents is not null and change_cents is not null)),
  foreign key (sale_id, business_id) references public.sales (id, business_id)
);
create index sale_payments_sale_idx on public.sale_payments (sale_id);

-- Completed sales never change.
create trigger sales_immutable before update or delete on public.sales
  for each row execute function private.forbid_mutation();
create trigger sale_items_immutable before update or delete on public.sale_items
  for each row execute function private.forbid_mutation();
create trigger sale_item_costs_immutable before update or delete on public.sale_item_costs
  for each row execute function private.forbid_mutation();
create trigger sale_payments_immutable before update or delete on public.sale_payments
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.invoice_series enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_item_costs enable row level security;
alter table public.sale_payments enable row level security;

-- invoice_series has no policy: only the backend touches it.
create policy sales_select on public.sales
  for select to authenticated using (
    private.has_permission(business_id, 'sales.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy sale_items_select on public.sale_items
  for select to authenticated using (
    exists (select 1 from public.sales s where s.id = sale_id)
  );
create policy sale_payments_select on public.sale_payments
  for select to authenticated using (
    exists (select 1 from public.sales s where s.id = sale_id)
  );
create policy sale_item_costs_select on public.sale_item_costs
  for select to authenticated using (
    private.has_permission(business_id, 'products.view_costs')
    and exists (select 1 from public.sale_items i where i.id = sale_item_id)
  );

grant select on public.sales, public.sale_items, public.sale_item_costs, public.sale_payments
  to authenticated;
grant all on public.invoice_series, public.sales, public.sale_items, public.sale_item_costs,
  public.sale_payments to service_role;
-- History is kept: nothing here is ever changed or removed.
revoke update, delete, truncate on public.sales, public.sale_items, public.sale_item_costs,
  public.sale_payments from service_role;

-- ---------------------------------------------------------------------------
-- create_sale
-- ---------------------------------------------------------------------------

-- p_items:    [{"variantId": "<uuid>", "quantity": 2,
--               "discount": {"type": "percent" | "amount", "value": 10}}, ...]
--             (percent is 0-100 with up to 2 decimals; amount is cents)
-- p_discount: null, or {"type": "percent" | "amount", "value": 5, "reason": "..."}
--             applied to the whole sale and shared across the lines
-- p_payments: [{"method": "cash", "tenderedCents": 10000},
--              {"method": "card", "amountCents": 2500, "reference": "AUTH123"}]
create function public.create_sale(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_key text,
  p_items jsonb,
  p_discount jsonb,
  p_payments jsonb,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.sales;
  v_item jsonb;
  v_pay jsonb;
  v_disc jsonb;
  v_sale_id uuid := gen_random_uuid();
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_n integer;
  v_i integer;
  -- per-line working values
  v_variant uuid;
  v_qty numeric;
  v_row record;
  v_rate integer;
  v_gross bigint;
  v_line_disc bigint;
  v_disc_kind text;
  v_disc_val numeric;
  v_bps integer;
  v_seen uuid[] := '{}';
  v_discounted boolean := false;
  -- sale-level discount working values
  v_net_sum bigint := 0;
  v_sale_disc bigint := 0;
  v_sale_reason text;
  v_alloc bigint[] := '{}';
  v_frac bigint[] := '{}';
  v_nets bigint[] := '{}';
  v_alloc_sum bigint := 0;
  v_left bigint;
  v_pick integer;
  v_best bigint;
  -- totals
  v_subtotal bigint := 0;
  v_total bigint := 0;
  v_vat bigint := 0;
  v_discount_total bigint := 0;
  v_rounding bigint := 0;
  v_due bigint;
  -- payments
  v_cash_tendered bigint := 0;
  v_cash_count integer := 0;
  v_card_total bigint := 0;
  v_card_count integer := 0;
  v_cash_due bigint;
  v_change bigint := 0;
  v_amount bigint;
  v_method text;
  -- results
  v_seq bigint;
  v_prefix text;
  v_invoice text;
  v_move jsonb;
  v_negative jsonb := '[]'::jsonb;
  v_item_id uuid;
  v_cost bigint;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'sales.create') then
    raise exception 'You do not have permission to ring up sales' using errcode = 'RO001';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, p_branch_id, true);

  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,100}$' then
    raise exception 'The sale needs a unique reference of 8-100 letters, numbers, - or _' using errcode = 'RO004';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  -- The same sale sent twice (retry, double click) must not be charged twice.
  -- Serialise concurrent submissions of one reference, then look for an earlier sale.
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':' || p_key, 0));
  select * into v_existing from public.sales
    where business_id = p_business_id and idempotency_key = p_key;
  if found then
    if v_existing.cashier_user_id <> p_actor or v_existing.branch_id <> p_branch_id then
      raise exception 'That sale reference was already used' using errcode = 'RO003';
    end if;
    return jsonb_build_object(
      'saleId', v_existing.id,
      'invoiceNumber', v_existing.invoice_number,
      'totalCents', v_existing.total_cents,
      'vatCents', v_existing.vat_cents,
      'roundingCents', v_existing.rounding_cents,
      'amountDueCents', v_existing.amount_due_cents,
      'changeCents', v_existing.change_cents,
      'negativeStock', '[]'::jsonb,
      'replayed', true
    );
  end if;

  -- ---- Items --------------------------------------------------------------
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Add at least one item to the sale' using errcode = 'RO004';
  end if;
  v_n := jsonb_array_length(p_items);
  if v_n < 1 or v_n > 100 then
    raise exception 'A sale needs between 1 and 100 lines' using errcode = 'RO004';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      v_variant := (v_item ->> 'variantId')::uuid;
    exception when invalid_text_representation then
      raise exception 'One of the items is not valid' using errcode = 'RO004';
    end;
    if v_variant = any (v_seen) then
      raise exception 'The same item is on the sale twice. Change its quantity instead.' using errcode = 'RO004';
    end if;
    v_seen := v_seen || v_variant;

    if jsonb_typeof(v_item -> 'quantity') is distinct from 'number' then
      raise exception 'Enter a quantity for every item' using errcode = 'RO004';
    end if;
    v_qty := (v_item ->> 'quantity')::numeric;
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty, 3) then
      raise exception 'Quantities must be above zero, with at most 3 decimals' using errcode = 'RO004';
    end if;

    select v.id as variant_id, v.name as variant_name, v.sku, v.selling_price_cents, v.is_active,
           p.name as product_name, p.unit, p.track_stock, p.is_active as product_active,
           p.tax_category_id, tc.name as tax_name, tc.treatment
      into v_row
      from public.product_variants v
      join public.products p on p.id = v.product_id and p.business_id = v.business_id
      join public.tax_categories tc on tc.id = p.tax_category_id and tc.business_id = p.business_id
      where v.id = v_variant and v.business_id = p_business_id;
    if not found then
      raise exception 'One of the items could not be found' using errcode = 'RO002';
    end if;
    if not v_row.is_active or not v_row.product_active then
      raise exception '% is no longer for sale',
        btrim(v_row.product_name || ' ' || v_row.variant_name) using errcode = 'RO003';
    end if;

    v_rate := private.current_rate_bps(p_business_id, v_row.tax_category_id);
    if v_rate is null then
      raise exception 'There is no VAT rate in force for %', v_row.tax_name using errcode = 'RO003';
    end if;

    -- round(price * quantity), half up, in whole cents
    v_gross := round(v_row.selling_price_cents * v_qty)::bigint;

    v_line_disc := 0;
    v_disc := v_item -> 'discount';
    if v_disc is not null and jsonb_typeof(v_disc) = 'object' then
      v_discounted := true;
      v_disc_kind := v_disc ->> 'type';
      if jsonb_typeof(v_disc -> 'value') is distinct from 'number' then
        raise exception 'Enter the discount amount' using errcode = 'RO004';
      end if;
      v_disc_val := (v_disc ->> 'value')::numeric;
      if v_disc_kind = 'percent' then
        if v_disc_val <= 0 or v_disc_val > 100 or v_disc_val <> round(v_disc_val, 2) then
          raise exception 'A percentage discount must be above 0 and at most 100, with up to 2 decimals'
            using errcode = 'RO004';
        end if;
        v_bps := round(v_disc_val * 100)::integer;
        v_line_disc := round(v_gross::numeric * v_bps / 10000)::bigint;
      elsif v_disc_kind = 'amount' then
        if v_disc_val <= 0 or v_disc_val <> trunc(v_disc_val) then
          raise exception 'A discount amount must be whole cents above zero' using errcode = 'RO004';
        end if;
        v_line_disc := v_disc_val::bigint;
      else
        raise exception 'A discount must be a percentage or an amount' using errcode = 'RO004';
      end if;
      if v_line_disc > v_gross then
        raise exception 'A discount cannot be more than the price of the item' using errcode = 'RO004';
      end if;
    elsif v_disc is not null and jsonb_typeof(v_disc) <> 'null' then
      raise exception 'The discount is not valid' using errcode = 'RO004';
    end if;

    v_lines := v_lines || jsonb_build_object(
      'variantId', v_row.variant_id,
      'description', btrim(v_row.product_name || case when v_row.variant_name = '' then '' else ' - ' || v_row.variant_name end),
      'sku', v_row.sku,
      'unit', v_row.unit,
      'taxName', v_row.tax_name,
      'treatment', v_row.treatment,
      'rateBps', v_rate,
      'quantity', v_qty,
      'unitPriceCents', v_row.selling_price_cents,
      'grossCents', v_gross,
      'lineDiscountCents', v_line_disc,
      'tracksStock', v_row.track_stock
    );
    v_net_sum := v_net_sum + (v_gross - v_line_disc);
    v_subtotal := v_subtotal + v_gross;
  end loop;

  -- ---- Whole-sale discount, shared across the lines ------------------------
  if p_discount is not null and jsonb_typeof(p_discount) = 'object' then
    v_discounted := true;
    v_disc_kind := p_discount ->> 'type';
    if jsonb_typeof(p_discount -> 'value') is distinct from 'number' then
      raise exception 'Enter the discount amount' using errcode = 'RO004';
    end if;
    v_disc_val := (p_discount ->> 'value')::numeric;
    v_sale_reason := nullif(btrim(p_discount ->> 'reason'), '');
    if v_sale_reason is not null and char_length(v_sale_reason) > 200 then
      raise exception 'The discount reason is too long (200 characters at most)' using errcode = 'RO004';
    end if;
    if v_disc_kind = 'percent' then
      if v_disc_val <= 0 or v_disc_val > 100 or v_disc_val <> round(v_disc_val, 2) then
        raise exception 'A percentage discount must be above 0 and at most 100, with up to 2 decimals'
          using errcode = 'RO004';
      end if;
      v_sale_disc := round(v_net_sum::numeric * round(v_disc_val * 100) / 10000)::bigint;
    elsif v_disc_kind = 'amount' then
      if v_disc_val <= 0 or v_disc_val <> trunc(v_disc_val) then
        raise exception 'A discount amount must be whole cents above zero' using errcode = 'RO004';
      end if;
      v_sale_disc := v_disc_val::bigint;
    else
      raise exception 'A discount must be a percentage or an amount' using errcode = 'RO004';
    end if;
    if v_sale_disc > v_net_sum then
      raise exception 'A discount cannot be more than the total of the sale' using errcode = 'RO004';
    end if;
  elsif p_discount is not null and jsonb_typeof(p_discount) <> 'null' then
    raise exception 'The discount is not valid' using errcode = 'RO004';
  end if;

  if v_discounted and not private.user_has_permission(p_actor, p_business_id, 'sales.discount') then
    raise exception 'You do not have permission to give discounts' using errcode = 'RO001';
  end if;

  -- Share the whole-sale discount across the lines in proportion to what each
  -- line costs after its own discount; leftover cents go to the largest
  -- remainders (earliest line first on a tie), so the parts add up exactly.
  for v_i in 0 .. v_n - 1 loop
    v_line := v_lines -> v_i;
    v_nets := v_nets || ((v_line ->> 'grossCents')::bigint - (v_line ->> 'lineDiscountCents')::bigint);
  end loop;
  for v_i in 1 .. v_n loop
    if v_sale_disc = 0 or v_net_sum = 0 then
      v_alloc := v_alloc || 0::bigint;
      v_frac := v_frac || 0::bigint;
    else
      v_alloc := v_alloc || ((v_sale_disc * v_nets[v_i]) / v_net_sum);
      v_frac := v_frac || ((v_sale_disc * v_nets[v_i]) % v_net_sum);
    end if;
    v_alloc_sum := v_alloc_sum + v_alloc[v_i];
  end loop;
  v_left := v_sale_disc - v_alloc_sum;
  while v_left > 0 loop
    v_pick := 0;
    v_best := -1;
    for v_i in 1 .. v_n loop
      if v_frac[v_i] > v_best and v_alloc[v_i] < v_nets[v_i] then
        v_best := v_frac[v_i];
        v_pick := v_i;
      end if;
    end loop;
    exit when v_pick = 0;
    v_alloc[v_pick] := v_alloc[v_pick] + 1;
    v_frac[v_pick] := -1;
    v_left := v_left - 1;
  end loop;

  -- ---- Line totals and VAT -------------------------------------------------
  for v_i in 1 .. v_n loop
    v_line := v_lines -> (v_i - 1);
    v_gross := (v_line ->> 'grossCents')::bigint;
    v_line_disc := (v_line ->> 'lineDiscountCents')::bigint + v_alloc[v_i];
    v_lines := jsonb_set(v_lines, array[(v_i - 1)::text], v_line || jsonb_build_object(
      'discountCents', v_line_disc,
      'totalCents', v_gross - v_line_disc,
      'vatCents', private.vat_portion(v_gross - v_line_disc, (v_line ->> 'rateBps')::integer)
    ));
    v_total := v_total + (v_gross - v_line_disc);
    v_vat := v_vat + private.vat_portion(v_gross - v_line_disc, (v_line ->> 'rateBps')::integer);
    v_discount_total := v_discount_total + v_line_disc;
  end loop;

  -- ---- Payments -------------------------------------------------------------
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) > 6 then
    raise exception 'The payment is not valid' using errcode = 'RO004';
  end if;
  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_method := v_pay ->> 'method';
    if v_method = 'cash' then
      if jsonb_typeof(v_pay -> 'tenderedCents') is distinct from 'number'
         or (v_pay ->> 'tenderedCents')::numeric <> trunc((v_pay ->> 'tenderedCents')::numeric)
         or (v_pay ->> 'tenderedCents')::numeric < 0
         or (v_pay ->> 'tenderedCents')::numeric > 9999999999 then
        raise exception 'Enter the cash handed over' using errcode = 'RO004';
      end if;
      v_cash_tendered := v_cash_tendered + (v_pay ->> 'tenderedCents')::bigint;
      v_cash_count := v_cash_count + 1;
    elsif v_method = 'card' then
      if jsonb_typeof(v_pay -> 'amountCents') is distinct from 'number'
         or (v_pay ->> 'amountCents')::numeric <> trunc((v_pay ->> 'amountCents')::numeric)
         or (v_pay ->> 'amountCents')::numeric <= 0
         or (v_pay ->> 'amountCents')::numeric > 9999999999 then
        raise exception 'Enter the card amount' using errcode = 'RO004';
      end if;
      if nullif(btrim(v_pay ->> 'reference'), '') is null or char_length(v_pay ->> 'reference') > 100 then
        raise exception 'Enter the approval reference shown on the card terminal' using errcode = 'RO004';
      end if;
      v_card_total := v_card_total + (v_pay ->> 'amountCents')::bigint;
      v_card_count := v_card_count + 1;
    else
      raise exception 'A payment must be cash or card' using errcode = 'RO004';
    end if;
  end loop;
  if v_cash_count > 1 then
    raise exception 'Enter the cash handed over once' using errcode = 'RO004';
  end if;

  -- Cash is rounded to 5 cents only when the whole sale is paid in cash.
  if v_card_count = 0 and v_cash_count = 1 then
    v_rounding := private.round_to_5_cents(v_total) - v_total;
  end if;
  v_due := v_total + v_rounding;

  if v_card_total > v_due then
    raise exception 'The card payments are more than the amount due' using errcode = 'RO004';
  end if;
  v_cash_due := v_due - v_card_total;
  if v_cash_due > 0 and v_cash_tendered < v_cash_due then
    raise exception 'The payment is short by % cents', v_cash_due - v_cash_tendered using errcode = 'RO004';
  end if;
  if v_cash_due = 0 and v_cash_tendered > 0 then
    raise exception '%', case when v_card_count = 0
        then 'Nothing is due after rounding, so no cash is needed'
        else 'No cash is needed: the cards cover the whole amount' end
      using errcode = 'RO004';
  end if;
  if v_due > 0 and v_cash_count = 0 and v_card_total <> v_due then
    raise exception 'The payment does not cover the amount due' using errcode = 'RO004';
  end if;
  v_change := case when v_cash_count = 1 then v_cash_tendered - v_cash_due else 0 end;

  -- ---- Stock: take it out in a fixed order, so two sales cannot deadlock ---
  for v_i in select i from generate_series(1, v_n) i
      order by (v_lines -> (i - 1) ->> 'variantId') loop
    v_line := v_lines -> (v_i - 1);
    if (v_line ->> 'tracksStock')::boolean then
      v_move := private.apply_stock_movement(
        p_actor, p_business_id, p_branch_id, (v_line ->> 'variantId')::uuid,
        -(v_line ->> 'quantity')::numeric, 'sale', null, null, 'sale', v_sale_id, true
      );
      if (v_move ->> 'quantity_after')::numeric < 0 then
        v_negative := v_negative || jsonb_build_object(
          'variantId', v_line ->> 'variantId',
          'description', v_line ->> 'description',
          'quantityAfter', (v_move ->> 'quantity_after')::numeric
        );
      end if;
    end if;
  end loop;

  -- ---- Invoice number: taken last and inside this transaction, so it is
  --      gap-free and a failed sale never uses one -------------------------
  insert into public.invoice_series (business_id) values (p_business_id)
    on conflict (business_id) do nothing;
  update public.invoice_series set next_number = next_number + 1
    where business_id = p_business_id
    returning prefix, next_number - 1 into v_prefix, v_seq;
  v_invoice := v_prefix || '-' || lpad(v_seq::text, 6, '0');

  -- ---- Store the sale ------------------------------------------------------
  insert into public.sales (
    id, business_id, branch_id, invoice_number, invoice_seq, cashier_user_id, item_count,
    subtotal_cents, discount_cents, total_cents, vat_cents, rounding_cents, amount_due_cents,
    change_cents, discount_reason, note, idempotency_key
  ) values (
    v_sale_id, p_business_id, p_branch_id, v_invoice, v_seq, p_actor, v_n,
    v_subtotal, v_discount_total, v_total, v_vat, v_rounding, v_due,
    v_change, v_sale_reason, nullif(btrim(p_note), ''), p_key
  );

  for v_i in 1 .. v_n loop
    v_line := v_lines -> (v_i - 1);
    v_item_id := gen_random_uuid();
    insert into public.sale_items (
      id, business_id, sale_id, line_no, variant_id, description, sku, unit, tax_category_name,
      tax_treatment, vat_rate_bps, quantity, unit_price_cents, gross_cents, discount_cents,
      total_cents, vat_cents, tracks_stock
    ) values (
      v_item_id, p_business_id, v_sale_id, v_i, (v_line ->> 'variantId')::uuid,
      v_line ->> 'description', v_line ->> 'sku', v_line ->> 'unit', v_line ->> 'taxName',
      v_line ->> 'treatment', (v_line ->> 'rateBps')::integer, (v_line ->> 'quantity')::numeric,
      (v_line ->> 'unitPriceCents')::bigint, (v_line ->> 'grossCents')::bigint,
      (v_line ->> 'discountCents')::bigint, (v_line ->> 'totalCents')::bigint,
      (v_line ->> 'vatCents')::bigint, (v_line ->> 'tracksStock')::boolean
    );
    select cost_price_cents into v_cost from public.variant_costs
      where variant_id = (v_line ->> 'variantId')::uuid;
    insert into public.sale_item_costs (sale_item_id, business_id, unit_cost_cents)
      values (v_item_id, p_business_id, coalesce(v_cost, 0));
  end loop;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    if v_pay ->> 'method' = 'cash' then
      insert into public.sale_payments (business_id, sale_id, method, amount_cents, tendered_cents, change_cents)
        values (p_business_id, v_sale_id, 'cash', v_cash_due, v_cash_tendered, v_change);
    else
      insert into public.sale_payments (business_id, sale_id, method, amount_cents, reference)
        values (p_business_id, v_sale_id, 'card', (v_pay ->> 'amountCents')::bigint,
                btrim(v_pay ->> 'reference'));
    end if;
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'sale.completed', 'sale', v_sale_id::text,
            jsonb_build_object('invoice_number', v_invoice, 'branch_id', p_branch_id,
                               'total_cents', v_total, 'discounted', v_discounted));

  return jsonb_build_object(
    'saleId', v_sale_id,
    'invoiceNumber', v_invoice,
    'totalCents', v_total,
    'vatCents', v_vat,
    'roundingCents', v_rounding,
    'amountDueCents', v_due,
    'changeCents', v_change,
    'negativeStock', v_negative,
    'replayed', false
  );
end;
$$;

revoke all on function public.create_sale(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_sale(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text) to service_role;
revoke all on function private.vat_portion(bigint, integer) from public, anon, authenticated;
revoke all on function private.round_to_5_cents(bigint) from public, anon, authenticated;
revoke all on function private.current_rate_bps(uuid, uuid) from public, anon, authenticated;
