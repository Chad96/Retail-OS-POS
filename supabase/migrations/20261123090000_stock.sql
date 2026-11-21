-- Phase 3b: branch-level stock, an append-only movement ledger, adjustments,
-- reorder levels and valuation.
--
-- Rules this migration enforces:
--   * Stock only changes through a movement. Movements are append-only; a
--     mistake is fixed with a reversal movement, never by editing history.
--   * stock_levels is the fast "how many now" answer, kept in step with the
--     ledger inside the same transaction, with the level row locked so two
--     people adjusting the same item cannot lose an update.
--   * Browsers can only read (RLS); every write is a SECURITY DEFINER function
--     that re-checks permission and branch access and writes the audit log.
--   * Quantities are numeric(14,3): decimals are allowed (kg, litres).

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('inventory.view', 'View stock levels and movement history for branches you can access'),
  ('inventory.adjust', 'Record stock in, damage, expiry, corrections and reversals; set reorder levels');

select private.grant_permission_to_system_roles('inventory.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('inventory.adjust', array['owner', 'manager']);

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
      'inventory.view', 'inventory.adjust'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array[
      'business.view', 'branches.view', 'products.view', 'inventory.view'
    ]);
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.stock_levels (
  business_id uuid not null,
  branch_id uuid not null,
  variant_id uuid not null,
  quantity numeric(14, 3) not null default 0,
  -- Deliberately no "quantity >= 0" check: Phase 4 will decide how a sale of
  -- uncounted stock is handled. Manual adjustments below refuse to go negative.
  reorder_level numeric(14, 3) check (reorder_level is null or reorder_level >= 0),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (branch_id, variant_id),
  foreign key (branch_id, business_id)
    references public.branches (id, business_id) on delete cascade,
  foreign key (variant_id, business_id)
    references public.product_variants (id, business_id) on delete cascade
);
create index stock_levels_business_idx on public.stock_levels (business_id, branch_id);

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  variant_id uuid not null,
  quantity_delta numeric(14, 3) not null check (quantity_delta <> 0),
  quantity_after numeric(14, 3) not null,
  reason text not null check (reason in (
    'opening_balance', 'stock_in', 'correction',
    'damaged', 'expired', 'lost', 'returned_to_supplier', 'reversal'
  )),
  note text check (note is null or char_length(note) <= 500),
  -- Set only on a reversal; unique so a movement can be reversed once.
  reverses_movement_id uuid references public.stock_movements (id),
  -- The cost per unit when this happened, so history keeps its value even
  -- after the cost price changes. Null when no cost was recorded.
  unit_cost_cents bigint,
  actor_user_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (branch_id, business_id)
    references public.branches (id, business_id),
  foreign key (variant_id, business_id)
    references public.product_variants (id, business_id),
  unique (id, business_id),
  check ((reason = 'reversal') = (reverses_movement_id is not null))
);
create unique index stock_movements_reversed_once on public.stock_movements (reverses_movement_id)
  where reverses_movement_id is not null;
create index stock_movements_branch_idx on public.stock_movements (business_id, branch_id, created_at desc);
create index stock_movements_variant_idx on public.stock_movements (variant_id, branch_id, created_at desc);

create trigger stock_movements_append_only before update or delete on public.stock_movements
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers, per branch
-- ---------------------------------------------------------------------------
alter table public.stock_levels enable row level security;
alter table public.stock_movements enable row level security;

create policy stock_levels_select on public.stock_levels
  for select to authenticated using (
    private.has_permission(business_id, 'inventory.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy stock_movements_select on public.stock_movements
  for select to authenticated using (
    private.has_permission(business_id, 'inventory.view')
    and private.has_branch_access(business_id, branch_id)
  );

grant select on public.stock_levels, public.stock_movements to authenticated;
grant all on public.stock_levels, public.stock_movements to service_role;
revoke update, delete, truncate on public.stock_movements from service_role;

-- ---------------------------------------------------------------------------
-- Does this person have access to this branch? (for the functions below,
-- which receive the actor explicitly rather than reading auth.uid())
-- ---------------------------------------------------------------------------
create function private.user_has_branch_access(p_user_id uuid, p_business_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.branches b on b.id = p_branch_id and b.business_id = m.business_id
    where m.business_id = p_business_id
      and m.user_id = p_user_id
      and m.status = 'active'
      and (
        m.all_branches
        or exists (
          select 1 from public.membership_branches mb
          where mb.membership_id = m.id and mb.branch_id = p_branch_id
        )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- The one place stock changes. No permission check here: only the public
-- functions below call it, after checking.
-- ---------------------------------------------------------------------------
create function private.apply_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_delta numeric,
  p_reason text,
  p_note text,
  p_reverses uuid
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
  -- Make sure a level row exists, then lock it for the rest of this
  -- transaction so concurrent adjustments queue up instead of overwriting.
  insert into public.stock_levels (business_id, branch_id, variant_id)
    values (p_business_id, p_branch_id, p_variant_id)
    on conflict (branch_id, variant_id) do nothing;

  select quantity into v_quantity
    from public.stock_levels
    where branch_id = p_branch_id and variant_id = p_variant_id
    for update;

  v_after := v_quantity + p_delta;
  if v_after < 0 then
    raise exception 'Only % in stock here, so % cannot be removed',
      trim_scale(v_quantity), trim_scale(abs(p_delta)) using errcode = 'RO003';
  end if;

  select cost_price_cents into v_cost from public.variant_costs where variant_id = p_variant_id;

  update public.stock_levels
    set quantity = v_after, version = version + 1, updated_at = now()
    where branch_id = p_branch_id and variant_id = p_variant_id;

  insert into public.stock_movements (
    business_id, branch_id, variant_id, quantity_delta, quantity_after, reason, note,
    reverses_movement_id, unit_cost_cents, actor_user_id
  ) values (
    p_business_id, p_branch_id, p_variant_id, p_delta, v_after, p_reason, nullif(btrim(p_note), ''),
    p_reverses, v_cost, p_actor
  ) returning id into v_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock.' || p_reason, 'stock_movement', v_id::text,
            jsonb_build_object('branch_id', p_branch_id, 'variant_id', p_variant_id,
                               'delta', p_delta, 'after', v_after));

  return jsonb_build_object('movement_id', v_id, 'quantity_after', v_after);
end;
$$;

-- Checks shared by adjust and reorder-level changes.
create function private.assert_stock_target(
  p_actor uuid, p_business_id uuid, p_branch_id uuid, p_variant_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active boolean;
  v_tracked boolean;
  v_branch_active boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'inventory.adjust') then
    raise exception 'You do not have permission to change stock' using errcode = 'RO001';
  end if;

  select is_active into v_branch_active from public.branches
    where id = p_branch_id and business_id = p_business_id;
  if v_branch_active is null then
    raise exception 'Branch not found' using errcode = 'RO002';
  end if;
  if not private.user_has_branch_access(p_actor, p_business_id, p_branch_id) then
    raise exception 'You do not have access to this branch' using errcode = 'RO001';
  end if;
  if not v_branch_active then
    raise exception 'This branch is inactive' using errcode = 'RO003';
  end if;

  select v.is_active, p.track_stock into v_active, v_tracked
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    where v.id = p_variant_id and v.business_id = p_business_id;
  if v_active is null then
    raise exception 'Item not found' using errcode = 'RO002';
  end if;
  if not v_tracked then
    raise exception 'Stock is not tracked for this product' using errcode = 'RO003';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Public write functions (service role only)
-- ---------------------------------------------------------------------------
create function public.record_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_delta numeric,
  p_reason text,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_stock_target(p_actor, p_business_id, p_branch_id, p_variant_id);

  if p_reason is null or p_reason not in (
    'opening_balance', 'stock_in', 'correction', 'damaged', 'expired', 'lost', 'returned_to_supplier'
  ) then
    raise exception 'Choose a valid reason' using errcode = 'RO004';
  end if;
  if p_delta is null or p_delta = 0 or abs(p_delta) > 999999999 or p_delta <> round(p_delta, 3) then
    raise exception 'Enter a quantity other than zero, with at most 3 decimals' using errcode = 'RO004';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  if p_reason in ('opening_balance', 'stock_in') and p_delta < 0 then
    raise exception 'This reason adds stock, so the quantity must be positive' using errcode = 'RO004';
  end if;
  if p_reason in ('damaged', 'expired', 'lost', 'returned_to_supplier') and p_delta > 0 then
    raise exception 'This reason removes stock, so the quantity must be negative' using errcode = 'RO004';
  end if;
  if p_reason = 'correction' and nullif(btrim(p_note), '') is null then
    raise exception 'Say why you are correcting the count' using errcode = 'RO004';
  end if;

  if p_reason = 'opening_balance' and exists (
    select 1 from public.stock_movements
    where branch_id = p_branch_id and variant_id = p_variant_id
  ) then
    raise exception 'Opening stock was already set for this item here. Use "Stock in" or "Correction".'
      using errcode = 'RO003';
  end if;

  return private.apply_stock_movement(
    p_actor, p_business_id, p_branch_id, p_variant_id, p_delta, p_reason, p_note, null
  );
end;
$$;

create function public.reverse_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_movement_id uuid,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_move public.stock_movements;
begin
  select * into v_move from public.stock_movements
    where id = p_movement_id and business_id = p_business_id;
  if not found then
    raise exception 'Movement not found' using errcode = 'RO002';
  end if;

  perform private.assert_stock_target(p_actor, p_business_id, v_move.branch_id, v_move.variant_id);

  if v_move.reason = 'reversal' then
    raise exception 'A reversal cannot itself be reversed. Record a new movement instead.' using errcode = 'RO003';
  end if;
  if exists (select 1 from public.stock_movements where reverses_movement_id = v_move.id) then
    raise exception 'This movement has already been reversed' using errcode = 'RO003';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  return private.apply_stock_movement(
    p_actor, p_business_id, v_move.branch_id, v_move.variant_id,
    -v_move.quantity_delta, 'reversal', p_note, v_move.id
  );
end;
$$;

-- Set (or clear, with null) the quantity at which an item counts as low.
create function public.set_reorder_level(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_level numeric
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_stock_target(p_actor, p_business_id, p_branch_id, p_variant_id);

  if p_level is not null and (p_level < 0 or p_level > 999999999 or p_level <> round(p_level, 3)) then
    raise exception 'Enter a reorder level of zero or more, with at most 3 decimals' using errcode = 'RO004';
  end if;

  insert into public.stock_levels (business_id, branch_id, variant_id, reorder_level)
    values (p_business_id, p_branch_id, p_variant_id, p_level)
    on conflict (branch_id, variant_id)
    do update set reorder_level = excluded.reorder_level, version = public.stock_levels.version + 1,
                  updated_at = now();

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock.reorder_level_set', 'stock_level', p_variant_id::text,
            jsonb_build_object('branch_id', p_branch_id, 'reorder_level', p_level));
end;
$$;

-- ---------------------------------------------------------------------------
-- Read functions: SECURITY INVOKER, so RLS decides what a caller sees.
-- ---------------------------------------------------------------------------

-- Stock for one branch: tracked, active items with their level, matched by
-- name/SKU (substring) or barcode (prefix). Cost columns are null for anyone
-- without products.view_costs because variant_costs is protected by RLS.
create function public.search_stock(
  p_business_id uuid,
  p_branch_id uuid,
  p_query text default null,
  p_status text default 'all',
  p_limit integer default 25,
  p_offset integer default 0
) returns table (
  variant_id uuid,
  product_id uuid,
  product_name text,
  variant_name text,
  sku text,
  unit text,
  quantity numeric,
  reorder_level numeric,
  is_low boolean,
  cost_price_cents bigint,
  value_cents bigint,
  total_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with term as (
    select nullif(btrim(p_query), '') as raw,
           private.escape_like(nullif(btrim(p_query), '')) as escaped
  ),
  rows as (
    select v.id as variant_id, p.id as product_id, p.name as product_name,
           v.name as variant_name, v.sku, p.unit,
           coalesce(l.quantity, 0) as quantity,
           l.reorder_level,
           (l.reorder_level is not null and coalesce(l.quantity, 0) <= l.reorder_level) as is_low,
           c.cost_price_cents,
           case when c.cost_price_cents is null then null
                else round(coalesce(l.quantity, 0) * c.cost_price_cents)::bigint end as value_cents
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    left join public.stock_levels l
      on l.variant_id = v.id and l.branch_id = p_branch_id
    left join public.variant_costs c on c.variant_id = v.id
    cross join term
    where v.business_id = p_business_id
      and p.track_stock and p.is_active and v.is_active
      and (
        term.raw is null
        or p.name ilike '%' || term.escaped || '%'
        or v.name ilike '%' || term.escaped || '%'
        or v.sku ilike '%' || term.escaped || '%'
        or exists (
          select 1 from public.barcodes b
          where b.variant_id = v.id and b.code ilike term.escaped || '%'
        )
      )
  )
  select r.variant_id, r.product_id, r.product_name, r.variant_name, r.sku, r.unit,
         r.quantity, r.reorder_level, r.is_low, r.cost_price_cents, r.value_cents,
         count(*) over ()
  from rows r
  where p_status = 'all'
     or (p_status = 'low' and r.is_low)
     or (p_status = 'out' and r.quantity <= 0)
  order by lower(r.product_name), lower(r.variant_name), r.variant_id
  limit least(greatest(p_limit, 1), 100)
  offset greatest(p_offset, 0);
$$;

-- Totals for one branch. value_cents is null unless the caller may see costs.
create function public.stock_summary(p_business_id uuid, p_branch_id uuid)
returns table (
  item_count bigint,
  low_count bigint,
  out_count bigint,
  value_cents bigint,
  uncosted_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with rows as (
    select coalesce(l.quantity, 0) as quantity,
           l.reorder_level,
           c.cost_price_cents
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    left join public.stock_levels l on l.variant_id = v.id and l.branch_id = p_branch_id
    left join public.variant_costs c on c.variant_id = v.id
    where v.business_id = p_business_id
      and p.track_stock and p.is_active and v.is_active
  )
  select count(*),
         count(*) filter (where reorder_level is not null and quantity <= reorder_level),
         count(*) filter (where quantity <= 0),
         case when bool_or(cost_price_cents is not null)
              then sum(round(quantity * cost_price_cents))::bigint end,
         count(*) filter (where cost_price_cents is null and quantity > 0)
  from rows;
$$;

revoke all on function public.record_stock_movement(uuid, uuid, uuid, uuid, numeric, text, text) from public, anon, authenticated;
revoke all on function public.reverse_stock_movement(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.set_reorder_level(uuid, uuid, uuid, uuid, numeric) from public, anon, authenticated;
revoke all on function public.search_stock(uuid, uuid, text, text, integer, integer) from public, anon;
revoke all on function public.stock_summary(uuid, uuid) from public, anon;

grant execute on function public.record_stock_movement(uuid, uuid, uuid, uuid, numeric, text, text) to service_role;
grant execute on function public.reverse_stock_movement(uuid, uuid, uuid, text) to service_role;
grant execute on function public.set_reorder_level(uuid, uuid, uuid, uuid, numeric) to service_role;
grant execute on function public.search_stock(uuid, uuid, text, text, integer, integer) to authenticated, service_role;
grant execute on function public.stock_summary(uuid, uuid) to authenticated, service_role;

revoke all on function private.apply_stock_movement(uuid, uuid, uuid, uuid, numeric, text, text, uuid) from public, anon, authenticated;
revoke all on function private.assert_stock_target(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.user_has_branch_access(uuid, uuid, uuid) from public, anon, authenticated;
