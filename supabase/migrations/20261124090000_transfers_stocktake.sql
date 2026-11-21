-- Phase 3c (part 1): transfers between branches and stocktakes.
--
-- Both only ever change stock through the same ledger as adjustments
-- (private.apply_stock_movement), so every unit that moves is a permanent,
-- audited movement and the level always equals the sum of the ledger.
--
-- Transfers are two steps: sending removes stock from the source branch and
-- the transfer is "in transit"; the destination then confirms what arrived.
-- Stocktakes record what was counted, remembering what the system expected at
-- that moment, and adjust only the difference found.

-- ---------------------------------------------------------------------------
-- Ledger: new reasons and a link back to the transfer / stocktake
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_reason_check;
alter table public.stock_movements add constraint stock_movements_reason_check check (reason in (
  'opening_balance', 'stock_in', 'correction',
  'damaged', 'expired', 'lost', 'returned_to_supplier', 'reversal',
  'transfer_out', 'transfer_in', 'transfer_cancelled', 'stocktake'
));

alter table public.stock_movements
  add column source_type text check (source_type in ('transfer', 'stocktake')),
  add column source_id uuid,
  add constraint stock_movements_source_pair check ((source_type is null) = (source_id is null));
create index stock_movements_source_idx on public.stock_movements (source_type, source_id)
  where source_id is not null;

-- Same behaviour as before, now able to record where a movement came from.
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
  p_source_id uuid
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

-- The 8-argument version used by adjustments now just delegates.
create or replace function private.apply_stock_movement(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_variant_id uuid,
  p_delta numeric,
  p_reason text,
  p_note text,
  p_reverses uuid
) returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.apply_stock_movement(
    p_actor, p_business_id, p_branch_id, p_variant_id, p_delta, p_reason, p_note, p_reverses,
    null::text, null::uuid
  );
$$;

revoke all on function private.apply_stock_movement(uuid, uuid, uuid, uuid, numeric, text, text, uuid, text, uuid)
  from public, anon, authenticated;

-- Movements that belong to a transfer or stocktake are undone from there, not
-- one by one, or the transfer's record would no longer match the ledger.
create or replace function public.reverse_stock_movement(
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
  if v_move.source_id is not null then
    raise exception 'This movement belongs to a transfer or stocktake. Cancel or correct it from there, or record a new adjustment.'
      using errcode = 'RO003';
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

-- ---------------------------------------------------------------------------
-- Transfers
-- ---------------------------------------------------------------------------
create table public.stock_transfers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  from_branch_id uuid not null,
  to_branch_id uuid not null,
  status text not null default 'in_transit' check (status in ('in_transit', 'received', 'cancelled')),
  note text check (note is null or char_length(note) <= 500),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  received_by uuid,
  received_at timestamptz,
  cancelled_by uuid,
  cancelled_at timestamptz,
  unique (id, business_id),
  check (from_branch_id <> to_branch_id),
  foreign key (from_branch_id, business_id) references public.branches (id, business_id),
  foreign key (to_branch_id, business_id) references public.branches (id, business_id)
);
create index stock_transfers_from_idx on public.stock_transfers (business_id, from_branch_id, created_at desc);
create index stock_transfers_to_idx on public.stock_transfers (business_id, to_branch_id, created_at desc);

create table public.stock_transfer_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  transfer_id uuid not null,
  variant_id uuid not null,
  quantity_sent numeric(14, 3) not null check (quantity_sent > 0),
  -- Null until the destination confirms; never more than was sent.
  quantity_received numeric(14, 3) check (quantity_received is null or quantity_received >= 0),
  unique (transfer_id, variant_id),
  check (quantity_received is null or quantity_received <= quantity_sent),
  foreign key (transfer_id, business_id) references public.stock_transfers (id, business_id) on delete cascade,
  foreign key (variant_id, business_id) references public.product_variants (id, business_id)
);
create index stock_transfer_items_transfer_idx on public.stock_transfer_items (transfer_id);

-- ---------------------------------------------------------------------------
-- Stocktakes
-- ---------------------------------------------------------------------------
create table public.stocktakes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  category_id uuid,
  status text not null default 'counting' check (status in ('counting', 'completed', 'cancelled')),
  started_by uuid not null,
  started_at timestamptz not null default now(),
  completed_by uuid,
  completed_at timestamptz,
  cancelled_by uuid,
  cancelled_at timestamptz,
  unique (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id),
  foreign key (category_id, business_id) references public.categories (id, business_id)
);
-- Only one count at a time per branch.
create unique index stocktakes_one_counting_per_branch on public.stocktakes (branch_id)
  where status = 'counting';
create index stocktakes_branch_idx on public.stocktakes (business_id, branch_id, started_at desc);

create table public.stocktake_lines (
  stocktake_id uuid not null,
  business_id uuid not null,
  variant_id uuid not null,
  -- What the system said when this line was counted (null until counted).
  expected_quantity numeric(14, 3),
  counted_quantity numeric(14, 3) check (counted_quantity is null or counted_quantity >= 0),
  counted_by uuid,
  counted_at timestamptz,
  primary key (stocktake_id, variant_id),
  check ((counted_quantity is null) = (expected_quantity is null)),
  foreign key (stocktake_id, business_id) references public.stocktakes (id, business_id) on delete cascade,
  foreign key (variant_id, business_id) references public.product_variants (id, business_id)
);

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers, per branch
-- ---------------------------------------------------------------------------
alter table public.stock_transfers enable row level security;
alter table public.stock_transfer_items enable row level security;
alter table public.stocktakes enable row level security;
alter table public.stocktake_lines enable row level security;

-- A transfer is visible to people who can use either of its branches.
create policy stock_transfers_select on public.stock_transfers
  for select to authenticated using (
    private.has_permission(business_id, 'inventory.view')
    and (
      private.has_branch_access(business_id, from_branch_id)
      or private.has_branch_access(business_id, to_branch_id)
    )
  );
create policy stock_transfer_items_select on public.stock_transfer_items
  for select to authenticated using (
    exists (select 1 from public.stock_transfers t where t.id = transfer_id)
  );
create policy stocktakes_select on public.stocktakes
  for select to authenticated using (
    private.has_permission(business_id, 'inventory.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy stocktake_lines_select on public.stocktake_lines
  for select to authenticated using (
    exists (select 1 from public.stocktakes s where s.id = stocktake_id)
  );

grant select on
  public.stock_transfers, public.stock_transfer_items, public.stocktakes, public.stocktake_lines
  to authenticated;
grant all on
  public.stock_transfers, public.stock_transfer_items, public.stocktakes, public.stocktake_lines
  to service_role;
-- History is kept: nothing here is ever deleted.
revoke delete, truncate on
  public.stock_transfers, public.stock_transfer_items, public.stocktakes, public.stocktake_lines
  from service_role;

-- ---------------------------------------------------------------------------
-- Shared checks
-- ---------------------------------------------------------------------------
create function private.assert_inventory_actor(p_actor uuid, p_business_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.user_has_permission(p_actor, p_business_id, 'inventory.adjust') then
    raise exception 'You do not have permission to change stock' using errcode = 'RO001';
  end if;
end;
$$;

-- The branch must exist in the business and be active; optionally the actor
-- must be allowed to use it.
create function private.assert_branch_usable(
  p_actor uuid, p_business_id uuid, p_branch_id uuid, p_require_access boolean
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active boolean;
begin
  select is_active into v_active from public.branches
    where id = p_branch_id and business_id = p_business_id;
  if v_active is null then
    raise exception 'Branch not found' using errcode = 'RO002';
  end if;
  if p_require_access and not private.user_has_branch_access(p_actor, p_business_id, p_branch_id) then
    raise exception 'You do not have access to this branch' using errcode = 'RO001';
  end if;
  if not v_active then
    raise exception 'This branch is inactive' using errcode = 'RO003';
  end if;
end;
$$;

create function private.assert_trackable_variant(p_business_id uuid, p_variant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active boolean;
  v_tracked boolean;
begin
  select v.is_active, p.track_stock into v_active, v_tracked
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    where v.id = p_variant_id and v.business_id = p_business_id;
  if v_active is null then
    raise exception 'Item not found' using errcode = 'RO002';
  end if;
  if not v_tracked then
    raise exception 'Stock is not tracked for one of these products' using errcode = 'RO003';
  end if;
end;
$$;

-- A positive quantity with at most 3 decimals, from a JSON number.
create function private.json_quantity(p_value jsonb) returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_q numeric;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'number' then
    raise exception 'Enter a quantity for every item' using errcode = 'RO004';
  end if;
  v_q := (p_value #>> '{}')::numeric;
  if v_q < 0 or v_q > 999999999 or v_q <> round(v_q, 3) then
    raise exception 'Quantities must be zero or more, with at most 3 decimals' using errcode = 'RO004';
  end if;
  return v_q;
end;
$$;

-- ---------------------------------------------------------------------------
-- Transfer functions
-- ---------------------------------------------------------------------------

-- p_items: [{"variantId": "<uuid>", "quantity": 3}, ...]
create function public.create_stock_transfer(
  p_actor uuid,
  p_business_id uuid,
  p_from_branch_id uuid,
  p_to_branch_id uuid,
  p_note text,
  p_items jsonb
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transfer uuid;
  v_item jsonb;
  v_variant uuid;
  v_qty numeric;
  v_seen uuid[] := '{}';
  v_count integer;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  if p_from_branch_id = p_to_branch_id then
    raise exception 'Choose two different branches' using errcode = 'RO004';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, p_from_branch_id, true);
  perform private.assert_branch_usable(p_actor, p_business_id, p_to_branch_id, false);

  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Add at least one item to transfer' using errcode = 'RO004';
  end if;
  v_count := jsonb_array_length(p_items);
  if v_count < 1 or v_count > 200 then
    raise exception 'A transfer needs between 1 and 200 items' using errcode = 'RO004';
  end if;

  insert into public.stock_transfers (business_id, from_branch_id, to_branch_id, note, created_by)
    values (p_business_id, p_from_branch_id, p_to_branch_id, nullif(btrim(p_note), ''), p_actor)
    returning id into v_transfer;

  -- Validate and store the items first.
  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      v_variant := (v_item ->> 'variantId')::uuid;
    exception when invalid_text_representation then
      raise exception 'One of the items is not valid' using errcode = 'RO004';
    end;
    v_qty := private.json_quantity(v_item -> 'quantity');
    if v_qty <= 0 then
      raise exception 'Every quantity must be above zero' using errcode = 'RO004';
    end if;
    if v_variant = any (v_seen) then
      raise exception 'The same item is listed twice' using errcode = 'RO004';
    end if;
    v_seen := v_seen || v_variant;
    perform private.assert_trackable_variant(p_business_id, v_variant);
    insert into public.stock_transfer_items (business_id, transfer_id, variant_id, quantity_sent)
      values (p_business_id, v_transfer, v_variant, v_qty);
  end loop;

  -- Take the stock out of the source branch, in a fixed order so two
  -- transfers touching the same items cannot deadlock. All or nothing: if any
  -- item is short, the whole transfer is refused.
  for v_variant, v_qty in
    select variant_id, quantity_sent from public.stock_transfer_items
      where transfer_id = v_transfer order by variant_id
  loop
    perform private.apply_stock_movement(
      p_actor, p_business_id, p_from_branch_id, v_variant, -v_qty, 'transfer_out',
      p_note, null, 'transfer', v_transfer
    );
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock_transfer.sent', 'stock_transfer', v_transfer::text,
            jsonb_build_object('from_branch_id', p_from_branch_id, 'to_branch_id', p_to_branch_id,
                               'items', v_count));
  return v_transfer;
end;
$$;

-- p_items (optional): [{"variantId": "<uuid>", "quantity": 2}, ...] for items
-- that arrived short. Anything not listed is taken as received in full.
create function public.receive_stock_transfer(
  p_actor uuid,
  p_business_id uuid,
  p_transfer_id uuid,
  p_items jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transfer public.stock_transfers;
  v_item public.stock_transfer_items;
  v_override jsonb;
  v_received numeric;
  v_short integer := 0;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  select * into v_transfer from public.stock_transfers
    where id = p_transfer_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Transfer not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_transfer.to_branch_id, true);
  if v_transfer.status <> 'in_transit' then
    raise exception 'This transfer is already %', replace(v_transfer.status, '_', ' ') using errcode = 'RO003';
  end if;

  if p_items is not null and jsonb_typeof(p_items) <> 'array' then
    raise exception 'The received quantities are not valid' using errcode = 'RO004';
  end if;

  -- Every override must name an item on this transfer.
  if p_items is not null then
    for v_override in select * from jsonb_array_elements(p_items) loop
      if not exists (
        select 1 from public.stock_transfer_items i
        where i.transfer_id = v_transfer.id
          and i.variant_id::text = (v_override ->> 'variantId')
      ) then
        raise exception 'One of the received items is not on this transfer' using errcode = 'RO004';
      end if;
    end loop;
  end if;

  for v_item in
    select * from public.stock_transfer_items where transfer_id = v_transfer.id order by variant_id
  loop
    v_received := v_item.quantity_sent;
    if p_items is not null then
      select private.json_quantity(o -> 'quantity') into v_received
        from jsonb_array_elements(p_items) o
        where o ->> 'variantId' = v_item.variant_id::text
        limit 1;
      v_received := coalesce(v_received, v_item.quantity_sent);
    end if;
    if v_received > v_item.quantity_sent then
      raise exception 'You cannot receive more than was sent' using errcode = 'RO004';
    end if;
    if v_received < v_item.quantity_sent then
      v_short := v_short + 1;
    end if;

    update public.stock_transfer_items set quantity_received = v_received where id = v_item.id;
    if v_received > 0 then
      perform private.apply_stock_movement(
        p_actor, p_business_id, v_transfer.to_branch_id, v_item.variant_id, v_received,
        'transfer_in', v_transfer.note, null, 'transfer', v_transfer.id
      );
    end if;
  end loop;

  update public.stock_transfers
    set status = 'received', received_by = p_actor, received_at = now()
    where id = v_transfer.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock_transfer.received', 'stock_transfer', v_transfer.id::text,
            jsonb_build_object('short_items', v_short));
  return jsonb_build_object('short_items', v_short);
end;
$$;

-- Cancelling an in-transit transfer puts the stock back in the source branch.
-- Either branch's staff can do it (the receiving side may refuse a delivery).
create function public.cancel_stock_transfer(
  p_actor uuid,
  p_business_id uuid,
  p_transfer_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transfer public.stock_transfers;
  v_item public.stock_transfer_items;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  select * into v_transfer from public.stock_transfers
    where id = p_transfer_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Transfer not found' using errcode = 'RO002';
  end if;
  if not (
    private.user_has_branch_access(p_actor, p_business_id, v_transfer.from_branch_id)
    or private.user_has_branch_access(p_actor, p_business_id, v_transfer.to_branch_id)
  ) then
    raise exception 'You do not have access to this transfer' using errcode = 'RO001';
  end if;
  if v_transfer.status <> 'in_transit' then
    raise exception 'This transfer is already %', replace(v_transfer.status, '_', ' ') using errcode = 'RO003';
  end if;

  for v_item in
    select * from public.stock_transfer_items where transfer_id = v_transfer.id order by variant_id
  loop
    perform private.apply_stock_movement(
      p_actor, p_business_id, v_transfer.from_branch_id, v_item.variant_id, v_item.quantity_sent,
      'transfer_cancelled', 'Transfer cancelled', null, 'transfer', v_transfer.id
    );
  end loop;

  update public.stock_transfers
    set status = 'cancelled', cancelled_by = p_actor, cancelled_at = now()
    where id = v_transfer.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stock_transfer.cancelled', 'stock_transfer', v_transfer.id::text,
            '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Stocktake functions
-- ---------------------------------------------------------------------------
create function public.start_stocktake(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_name text,
  p_category_id uuid
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_lines integer;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);
  perform private.assert_branch_usable(p_actor, p_business_id, p_branch_id, true);

  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then
    raise exception 'Give the stocktake a name (up to 80 characters)' using errcode = 'RO004';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.categories where id = p_category_id and business_id = p_business_id
  ) then
    raise exception 'Category not found' using errcode = 'RO002';
  end if;
  if exists (
    select 1 from public.stocktakes where branch_id = p_branch_id and status = 'counting'
  ) then
    raise exception 'A stocktake is already in progress for this branch. Finish or cancel it first.'
      using errcode = 'RO003';
  end if;

  insert into public.stocktakes (business_id, branch_id, name, category_id, started_by)
    values (p_business_id, p_branch_id, btrim(p_name), p_category_id, p_actor)
    returning id into v_id;

  insert into public.stocktake_lines (stocktake_id, business_id, variant_id)
    select v_id, p_business_id, v.id
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    where v.business_id = p_business_id
      and p.track_stock and p.is_active and v.is_active
      and (p_category_id is null or p.category_id = p_category_id);
  get diagnostics v_lines = row_count;

  if v_lines = 0 then
    raise exception 'There is nothing to count: no tracked items match' using errcode = 'RO003';
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stocktake.started', 'stocktake', v_id::text,
            jsonb_build_object('branch_id', p_branch_id, 'items', v_lines));
  return v_id;
end;
$$;

-- Record (or clear, with null) what was counted for one item. The system's
-- level at this moment is remembered as "expected".
create function public.record_stocktake_count(
  p_actor uuid,
  p_business_id uuid,
  p_stocktake_id uuid,
  p_variant_id uuid,
  p_counted numeric
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_take public.stocktakes;
  v_expected numeric(14, 3);
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  select * into v_take from public.stocktakes
    where id = p_stocktake_id and business_id = p_business_id;
  if not found then
    raise exception 'Stocktake not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_take.branch_id, true);
  if v_take.status <> 'counting' then
    raise exception 'This stocktake is already %', v_take.status using errcode = 'RO003';
  end if;
  if not exists (
    select 1 from public.stocktake_lines where stocktake_id = v_take.id and variant_id = p_variant_id
  ) then
    raise exception 'That item is not part of this stocktake' using errcode = 'RO002';
  end if;
  if p_counted is not null and (p_counted < 0 or p_counted > 999999999 or p_counted <> round(p_counted, 3)) then
    raise exception 'Enter a count of zero or more, with at most 3 decimals' using errcode = 'RO004';
  end if;

  if p_counted is null then
    update public.stocktake_lines
      set counted_quantity = null, expected_quantity = null, counted_by = null, counted_at = null
      where stocktake_id = v_take.id and variant_id = p_variant_id;
    return jsonb_build_object('expected', null, 'variance', null);
  end if;

  select coalesce(
    (select quantity from public.stock_levels where branch_id = v_take.branch_id and variant_id = p_variant_id),
    0
  ) into v_expected;

  update public.stocktake_lines
    set counted_quantity = p_counted, expected_quantity = v_expected,
        counted_by = p_actor, counted_at = now()
    where stocktake_id = v_take.id and variant_id = p_variant_id;

  return jsonb_build_object('expected', v_expected, 'variance', p_counted - v_expected);
end;
$$;

-- Applies the differences found (counted minus what was expected when the
-- item was counted), so sales or deliveries since then are not undone.
-- Items that were not counted are left alone. All or nothing.
create function public.complete_stocktake(
  p_actor uuid,
  p_business_id uuid,
  p_stocktake_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_take public.stocktakes;
  v_line public.stocktake_lines;
  v_adjusted integer := 0;
  v_unchanged integer := 0;
  v_uncounted integer := 0;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  select * into v_take from public.stocktakes
    where id = p_stocktake_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Stocktake not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_take.branch_id, true);
  if v_take.status <> 'counting' then
    raise exception 'This stocktake is already %', v_take.status using errcode = 'RO003';
  end if;

  for v_line in
    select * from public.stocktake_lines where stocktake_id = v_take.id order by variant_id
  loop
    if v_line.counted_quantity is null then
      v_uncounted := v_uncounted + 1;
    elsif v_line.counted_quantity = v_line.expected_quantity then
      v_unchanged := v_unchanged + 1;
    else
      perform private.apply_stock_movement(
        p_actor, p_business_id, v_take.branch_id, v_line.variant_id,
        v_line.counted_quantity - v_line.expected_quantity, 'stocktake',
        'Stocktake: ' || v_take.name, null, 'stocktake', v_take.id
      );
      v_adjusted := v_adjusted + 1;
    end if;
  end loop;

  update public.stocktakes
    set status = 'completed', completed_by = p_actor, completed_at = now()
    where id = v_take.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stocktake.completed', 'stocktake', v_take.id::text,
            jsonb_build_object('adjusted', v_adjusted, 'unchanged', v_unchanged, 'uncounted', v_uncounted));
  return jsonb_build_object('adjusted', v_adjusted, 'unchanged', v_unchanged, 'uncounted', v_uncounted);
end;
$$;

create function public.cancel_stocktake(
  p_actor uuid,
  p_business_id uuid,
  p_stocktake_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_take public.stocktakes;
begin
  perform private.assert_inventory_actor(p_actor, p_business_id);

  select * into v_take from public.stocktakes
    where id = p_stocktake_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Stocktake not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_take.branch_id, true);
  if v_take.status <> 'counting' then
    raise exception 'This stocktake is already %', v_take.status using errcode = 'RO003';
  end if;

  update public.stocktakes
    set status = 'cancelled', cancelled_by = p_actor, cancelled_at = now()
    where id = v_take.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'stocktake.cancelled', 'stocktake', v_take.id::text, '{}'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants: the backend only
-- ---------------------------------------------------------------------------
revoke all on function public.create_stock_transfer(uuid, uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.receive_stock_transfer(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.cancel_stock_transfer(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.start_stocktake(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.record_stocktake_count(uuid, uuid, uuid, uuid, numeric) from public, anon, authenticated;
revoke all on function public.complete_stocktake(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.cancel_stocktake(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.assert_inventory_actor(uuid, uuid) from public, anon, authenticated;
revoke all on function private.assert_branch_usable(uuid, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function private.assert_trackable_variant(uuid, uuid) from public, anon, authenticated;
revoke all on function private.json_quantity(jsonb) from public, anon, authenticated;

grant execute on function public.create_stock_transfer(uuid, uuid, uuid, uuid, text, jsonb) to service_role;
grant execute on function public.receive_stock_transfer(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.cancel_stock_transfer(uuid, uuid, uuid) to service_role;
grant execute on function public.start_stocktake(uuid, uuid, uuid, text, uuid) to service_role;
grant execute on function public.record_stocktake_count(uuid, uuid, uuid, uuid, numeric) to service_role;
grant execute on function public.complete_stocktake(uuid, uuid, uuid) to service_role;
grant execute on function public.cancel_stocktake(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Stocktake reads (SECURITY INVOKER: RLS decides what a caller sees)
-- ---------------------------------------------------------------------------

-- A page of a stocktake's lines. p_filter: 'all', 'uncounted' (not counted
-- yet) or 'variance' (counted and different from what was expected).
create function public.search_stocktake_lines(
  p_business_id uuid,
  p_stocktake_id uuid,
  p_query text default null,
  p_filter text default 'all',
  p_limit integer default 50,
  p_offset integer default 0
) returns table (
  variant_id uuid,
  product_name text,
  variant_name text,
  sku text,
  unit text,
  expected_quantity numeric,
  counted_quantity numeric,
  variance numeric,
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
    select l.variant_id, p.name as product_name, v.name as variant_name, v.sku, p.unit,
           l.expected_quantity, l.counted_quantity,
           l.counted_quantity - l.expected_quantity as variance
    from public.stocktake_lines l
    join public.product_variants v on v.id = l.variant_id and v.business_id = l.business_id
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    cross join term
    where l.business_id = p_business_id
      and l.stocktake_id = p_stocktake_id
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
  select r.variant_id, r.product_name, r.variant_name, r.sku, r.unit,
         r.expected_quantity, r.counted_quantity, r.variance, count(*) over ()
  from rows r
  where p_filter = 'all'
     or (p_filter = 'uncounted' and r.counted_quantity is null)
     or (p_filter = 'variance' and r.counted_quantity is not null and r.variance <> 0)
  order by lower(r.product_name), lower(r.variant_name), r.variant_id
  limit least(greatest(p_limit, 1), 100)
  offset greatest(p_offset, 0);
$$;

create function public.stocktake_progress(p_business_id uuid, p_stocktake_id uuid)
returns table (total bigint, counted bigint, with_variance bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*),
         count(*) filter (where counted_quantity is not null),
         count(*) filter (where counted_quantity is not null and counted_quantity <> expected_quantity)
  from public.stocktake_lines
  where business_id = p_business_id and stocktake_id = p_stocktake_id;
$$;

revoke all on function public.search_stocktake_lines(uuid, uuid, text, text, integer, integer) from public, anon;
revoke all on function public.stocktake_progress(uuid, uuid) from public, anon;
grant execute on function public.search_stocktake_lines(uuid, uuid, text, text, integer, integer) to authenticated, service_role;
grant execute on function public.stocktake_progress(uuid, uuid) to authenticated, service_role;
