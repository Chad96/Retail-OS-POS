-- Phase 7b: loyalty points and rewards.
--
-- Rules this migration enforces:
--   * Loyalty is OFF until a business switches it on. A customer earns and redeems
--     only after joining (a recorded consent, separate from marketing consent).
--   * Points are earned on what the customer actually paid: the sale total AFTER
--     discounts, EXCLUDING VAT, times the business's points-per-rand, rounded down.
--   * Every change to a balance is a row in an append-only ledger, written in the same
--     transaction as whatever caused it (a sale, a refund or a manager's adjustment).
--     customers.loyalty_points is that ledger's running total, kept by the same
--     functions, so the two cannot drift.
--   * A reward is a fixed amount off the whole sale for a number of points. The
--     discount is worked out here from the reward, never sent by the browser, and
--     cannot be combined with another discount. A cashier may redeem a reward (the
--     programme grants it) even though cashiers may not discount by hand.
--   * A refund takes back a proportional share of the points the sale earned. The
--     balance may go negative rather than blocking the refund. Points spent on a
--     reward are not given back: the discount was already reflected in what was paid.
--   * A manual adjustment needs a reason and cannot take a balance below zero.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('loyalty.view', 'See whether loyalty is on, its rewards, and a customer''s points'),
  ('loyalty.manage', 'Turn loyalty on or off, set the earning rate, manage rewards and adjust points');

select private.grant_permission_to_system_roles('loyalty.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('loyalty.manage', array['owner', 'manager']);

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
      'purchases.view', 'purchases.manage', 'purchases.approve', 'purchases.receive',
      'customers.view', 'customers.create', 'customers.manage',
      'loyalty.view', 'loyalty.manage'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array[
      'business.view', 'branches.view', 'products.view', 'inventory.view',
      'sales.create', 'sales.view',
      'registers.view', 'shifts.operate',
      'customers.view', 'customers.create',
      'loyalty.view'
    ]);
end;
$$;

-- ---------------------------------------------------------------------------
-- Settings, rewards, balances and the ledger
-- ---------------------------------------------------------------------------
create table public.loyalty_settings (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  enabled boolean not null default false,
  -- Points earned per R1 spent (excluding VAT, after discounts).
  points_per_rand integer not null default 1 check (points_per_rand between 1 and 100),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.loyalty_rewards (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  points_cost integer not null check (points_cost between 1 and 1000000),
  -- A fixed amount off the whole sale, VAT-inclusive cents, like any sale discount.
  discount_cents bigint not null check (discount_cents between 1 and 99999999),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);
create unique index loyalty_rewards_name_key on public.loyalty_rewards (business_id, lower(name));

alter table public.customers
  add column loyalty_enrolled_at timestamptz,
  add column loyalty_enrolled_by uuid,
  add column loyalty_points integer not null default 0;

create table public.loyalty_ledger (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  customer_id uuid not null,
  -- Positive adds points, negative takes them away. Never zero.
  points integer not null check (points <> 0),
  reason text not null check (reason in ('earn', 'redeem', 'refund', 'adjustment')),
  sale_id uuid,
  refund_id uuid,
  reward_id uuid,
  note text check (note is null or char_length(note) <= 200),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (customer_id, business_id) references public.customers (id, business_id),
  foreign key (sale_id, business_id) references public.sales (id, business_id),
  foreign key (reward_id, business_id) references public.loyalty_rewards (id, business_id)
);
create index loyalty_ledger_customer_idx on public.loyalty_ledger (business_id, customer_id, created_at desc);
create index loyalty_ledger_sale_idx on public.loyalty_ledger (business_id, sale_id) where sale_id is not null;

create trigger loyalty_ledger_immutable before update or delete on public.loyalty_ledger
  for each row execute function private.forbid_mutation();
revoke update, delete, truncate on public.loyalty_ledger from service_role;

alter table public.loyalty_settings enable row level security;
alter table public.loyalty_rewards enable row level security;
alter table public.loyalty_ledger enable row level security;
create policy loyalty_settings_select on public.loyalty_settings
  for select to authenticated using (private.has_permission(business_id, 'loyalty.view'));
create policy loyalty_rewards_select on public.loyalty_rewards
  for select to authenticated using (private.has_permission(business_id, 'loyalty.view'));
create policy loyalty_ledger_select on public.loyalty_ledger
  for select to authenticated using (private.has_permission(business_id, 'loyalty.manage'));
grant select on public.loyalty_settings, public.loyalty_rewards, public.loyalty_ledger to authenticated;

-- The one place a balance changes: a ledger row and the running total, together.
-- The caller has already locked the customer row.
create function private.post_loyalty(
  p_business_id uuid,
  p_customer_id uuid,
  p_points integer,
  p_reason text,
  p_actor uuid,
  p_sale_id uuid default null,
  p_refund_id uuid default null,
  p_reward_id uuid default null,
  p_note text default null
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance integer;
begin
  insert into public.loyalty_ledger
    (business_id, customer_id, points, reason, sale_id, refund_id, reward_id, note, created_by)
    values (p_business_id, p_customer_id, p_points, p_reason, p_sale_id, p_refund_id, p_reward_id,
            p_note, p_actor);
  update public.customers set loyalty_points = loyalty_points + p_points
    where id = p_customer_id and business_id = p_business_id
    returning loyalty_points into v_balance;
  return v_balance;
end;
$$;
revoke all on function private.post_loyalty(uuid, uuid, integer, text, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- create_sale: the same function, except that a loyalty reward may be applied by
-- someone who cannot discount by hand (see the marked condition).
-- ---------------------------------------------------------------------------
create or replace function public.create_sale(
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

  -- A loyalty reward is a discount the programme itself grants: create_sale_for_customer
  -- (and only it, inside its own transaction) marks the sale with this setting once it
  -- has checked the customer, the reward and the points.
  if v_discounted
     and coalesce(current_setting('retailos.loyalty_reward', true), '') <> 'on'
     and not private.user_has_permission(p_actor, p_business_id, 'sales.discount') then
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

-- ---------------------------------------------------------------------------
-- create_sale_for_customer: a sale, its customer, its reward and its points
-- ---------------------------------------------------------------------------
drop function public.create_sale_for_customer(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text, uuid);

create function public.create_sale_for_customer(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_key text,
  p_items jsonb,
  p_discount jsonb,
  p_payments jsonb,
  p_note text,
  p_customer_id uuid,
  p_reward_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_settings public.loyalty_settings;
  v_reward public.loyalty_rewards;
  v_discount jsonb := p_discount;
  v_result jsonb;
  v_sale public.sales;
  v_earned integer := 0;
  v_redeemed integer := 0;
  v_balance integer;
  v_item jsonb;
begin
  if p_reward_id is not null and p_customer_id is null then
    raise exception 'Choose a customer to redeem a reward' using errcode = 'RO004';
  end if;

  if p_customer_id is not null then
    if not private.user_has_permission(p_actor, p_business_id, 'customers.view') then
      raise exception 'You do not have permission to attach a customer' using errcode = 'RO001';
    end if;
    -- Locked until the sale is done, so two sales cannot spend the same points.
    select * into v_customer from public.customers
      where id = p_customer_id and business_id = p_business_id
      for update;
    if not found then
      raise exception 'Customer not found' using errcode = 'RO002';
    end if;
    if not v_customer.is_active or v_customer.anonymised_at is not null then
      raise exception 'This customer is archived and cannot be added to a sale'
        using errcode = 'RO003';
    end if;
    select * into v_settings from public.loyalty_settings where business_id = p_business_id;
  end if;

  if p_reward_id is not null then
    if not private.user_has_permission(p_actor, p_business_id, 'loyalty.view') then
      raise exception 'You do not have permission to redeem rewards' using errcode = 'RO001';
    end if;
    if v_discount is not null and jsonb_typeof(v_discount) <> 'null' then
      raise exception 'A reward cannot be combined with another discount' using errcode = 'RO004';
    end if;
    for v_item in select * from jsonb_array_elements(p_items) loop
      if v_item ? 'discount' and jsonb_typeof(v_item -> 'discount') <> 'null' then
        raise exception 'A reward cannot be combined with another discount' using errcode = 'RO004';
      end if;
    end loop;
    if v_settings.enabled is distinct from true then
      raise exception 'Loyalty is not switched on' using errcode = 'RO003';
    end if;
    if v_customer.loyalty_enrolled_at is null then
      raise exception 'This customer has not joined the loyalty programme' using errcode = 'RO003';
    end if;
    select * into v_reward from public.loyalty_rewards
      where id = p_reward_id and business_id = p_business_id;
    if not found or not v_reward.is_active then
      raise exception 'That reward is not available' using errcode = 'RO002';
    end if;
    if v_customer.loyalty_points < v_reward.points_cost then
      raise exception 'Not enough points: % needed, % available',
        v_reward.points_cost, v_customer.loyalty_points using errcode = 'RO003';
    end if;
    v_discount := jsonb_build_object(
      'type', 'amount', 'value', v_reward.discount_cents,
      'reason', 'Loyalty reward: ' || v_reward.name
    );
    perform set_config('retailos.loyalty_reward', 'on', true);
  end if;

  v_result := public.create_sale(
    p_actor, p_business_id, p_branch_id, p_key, p_items, v_discount, p_payments, p_note
  );
  perform set_config('retailos.loyalty_reward', 'off', true);

  -- A replayed request has already recorded everything; nothing is written twice.
  if coalesce((v_result ->> 'replayed')::boolean, false) then
    return v_result;
  end if;

  if p_customer_id is not null then
    insert into public.sale_customers (sale_id, business_id, customer_id)
      values ((v_result ->> 'saleId')::uuid, p_business_id, p_customer_id);

    if v_settings.enabled is true and v_customer.loyalty_enrolled_at is not null then
      select * into v_sale from public.sales
        where id = (v_result ->> 'saleId')::uuid and business_id = p_business_id;
      v_balance := v_customer.loyalty_points;
      if p_reward_id is not null then
        v_redeemed := v_reward.points_cost;
        v_balance := private.post_loyalty(
          p_business_id, p_customer_id, -v_redeemed, 'redeem', p_actor, v_sale.id, null,
          v_reward.id, v_reward.name
        );
      end if;
      -- What was paid, after discounts, without VAT; rounded down.
      v_earned := floor(
        greatest(v_sale.total_cents - v_sale.vat_cents, 0)::numeric
        * v_settings.points_per_rand / 100
      )::integer;
      if v_earned > 0 then
        v_balance := private.post_loyalty(
          p_business_id, p_customer_id, v_earned, 'earn', p_actor, v_sale.id
        );
      end if;
      v_result := v_result || jsonb_build_object(
        'loyalty', jsonb_build_object(
          'earned', v_earned, 'redeemed', v_redeemed, 'balance', v_balance
        )
      );
    end if;
  end if;
  return v_result;
end;
$$;

revoke all on function public.create_sale_for_customer(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_sale_for_customer(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text, uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- Refunds take back a proportional share of the points the sale earned
-- ---------------------------------------------------------------------------
create function private.reverse_loyalty_on_refund() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_customer_id uuid;
  v_earned bigint;
  v_done bigint;
  v_sale_total bigint;
  v_refunded bigint;
  v_target bigint;
  v_delta bigint;
begin
  select customer_id into v_customer_id from public.sale_customers
    where sale_id = new.sale_id and business_id = new.business_id;
  if v_customer_id is null then
    return new;
  end if;
  select * into v_customer from public.customers
    where id = v_customer_id and business_id = new.business_id
    for update;
  -- Someone who has left the programme (or been anonymised) has no points to take back.
  if v_customer.loyalty_enrolled_at is null or v_customer.anonymised_at is not null then
    return new;
  end if;
  select coalesce(sum(points), 0) into v_earned from public.loyalty_ledger
    where business_id = new.business_id and sale_id = new.sale_id and reason = 'earn';
  if v_earned <= 0 then
    return new;
  end if;
  select total_cents into v_sale_total from public.sales
    where id = new.sale_id and business_id = new.business_id;
  if v_sale_total is null or v_sale_total <= 0 then
    return new;
  end if;
  select coalesce(sum(total_cents), 0) into v_refunded from public.refunds
    where business_id = new.business_id and sale_id = new.sale_id;
  v_target := least(v_earned, floor(v_earned::numeric * v_refunded / v_sale_total)::bigint);
  select coalesce(-sum(points), 0) into v_done from public.loyalty_ledger
    where business_id = new.business_id and sale_id = new.sale_id and reason = 'refund';
  v_delta := v_target - v_done;
  if v_delta > 0 then
    perform private.post_loyalty(
      new.business_id, v_customer_id, -v_delta::integer, 'refund', null, new.sale_id, new.id
    );
  end if;
  return new;
end;
$$;
create trigger refunds_reverse_loyalty after insert on public.refunds
  for each row execute function private.reverse_loyalty_on_refund();
revoke all on function private.reverse_loyalty_on_refund() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Joining, leaving and adjusting
-- ---------------------------------------------------------------------------
create function public.enrol_loyalty(p_actor uuid, p_business_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_enabled boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'customers.create') then
    raise exception 'You do not have permission to enrol customers' using errcode = 'RO001';
  end if;
  select enabled into v_enabled from public.loyalty_settings where business_id = p_business_id;
  if v_enabled is distinct from true then
    raise exception 'Loyalty is not switched on' using errcode = 'RO003';
  end if;
  select * into v_customer from public.customers
    where id = p_customer_id and business_id = p_business_id for update;
  if not found then
    raise exception 'Customer not found' using errcode = 'RO002';
  end if;
  if not v_customer.is_active or v_customer.anonymised_at is not null then
    raise exception 'This customer is archived and cannot join' using errcode = 'RO003';
  end if;
  if v_customer.loyalty_enrolled_at is not null then
    raise exception 'This customer has already joined' using errcode = 'RO003';
  end if;
  update public.customers set
    loyalty_enrolled_at = now(), loyalty_enrolled_by = p_actor, updated_at = now()
    where id = p_customer_id;
  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id)
    values (p_business_id, p_actor, 'loyalty.enrolled', 'customer', p_customer_id::text);
  return jsonb_build_object('points', v_customer.loyalty_points);
end;
$$;

create function public.leave_loyalty(p_actor uuid, p_business_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'customers.manage') then
    raise exception 'You do not have permission to remove customers from loyalty'
      using errcode = 'RO001';
  end if;
  select * into v_customer from public.customers
    where id = p_customer_id and business_id = p_business_id for update;
  if not found then
    raise exception 'Customer not found' using errcode = 'RO002';
  end if;
  if v_customer.anonymised_at is not null then
    raise exception 'This customer has been anonymised' using errcode = 'RO003';
  end if;
  if v_customer.loyalty_enrolled_at is null then
    raise exception 'This customer is not in the loyalty programme' using errcode = 'RO003';
  end if;
  -- Leaving forfeits the points, and the ledger says so.
  if v_customer.loyalty_points <> 0 then
    perform private.post_loyalty(
      p_business_id, p_customer_id, -v_customer.loyalty_points, 'adjustment', p_actor,
      null, null, null, 'Left the loyalty programme'
    );
  end if;
  update public.customers set loyalty_enrolled_at = null, loyalty_enrolled_by = null,
    updated_at = now() where id = p_customer_id;
  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'loyalty.left', 'customer', p_customer_id::text,
            jsonb_build_object('forfeited_points', v_customer.loyalty_points));
  return jsonb_build_object('points', 0);
end;
$$;

create function public.adjust_loyalty(
  p_actor uuid, p_business_id uuid, p_customer_id uuid, p_points integer, p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_reason text := nullif(btrim(p_reason), '');
  v_balance integer;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'loyalty.manage') then
    raise exception 'You do not have permission to adjust points' using errcode = 'RO001';
  end if;
  if p_points is null or p_points = 0 or abs(p_points) > 1000000 then
    raise exception 'Enter a number of points other than zero' using errcode = 'RO004';
  end if;
  if v_reason is null then
    raise exception 'Say why you are adjusting the points' using errcode = 'RO004';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;
  select * into v_customer from public.customers
    where id = p_customer_id and business_id = p_business_id for update;
  if not found then
    raise exception 'Customer not found' using errcode = 'RO002';
  end if;
  if v_customer.loyalty_enrolled_at is null or v_customer.anonymised_at is not null then
    raise exception 'This customer is not in the loyalty programme' using errcode = 'RO003';
  end if;
  if v_customer.loyalty_points + p_points < 0 then
    raise exception 'That would take the balance below zero (% points available)',
      v_customer.loyalty_points using errcode = 'RO003';
  end if;
  v_balance := private.post_loyalty(
    p_business_id, p_customer_id, p_points, 'adjustment', p_actor, null, null, null, v_reason
  );
  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'loyalty.adjusted', 'customer', p_customer_id::text,
            jsonb_build_object('points', p_points));
  return jsonb_build_object('points', v_balance);
end;
$$;

revoke all on function public.enrol_loyalty(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.leave_loyalty(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.adjust_loyalty(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.enrol_loyalty(uuid, uuid, uuid) to service_role;
grant execute on function public.leave_loyalty(uuid, uuid, uuid) to service_role;
grant execute on function public.adjust_loyalty(uuid, uuid, uuid, integer, text) to service_role;
