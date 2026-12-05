-- Phase 5a: registers and shifts.
--
-- A REGISTER is a named till (a cash drawer) at a branch. A SHIFT is a period
-- one person works a register: it opens with a counted float and closes with a
-- counted amount, and the database works out what SHOULD be in the drawer.
--
-- Rules this migration enforces:
--   * The database is the authority on expected cash:
--       expected = opening float + cash taken for sales - cash paid back in refunds
--     (cash taken is the cash DUE after rounding, so change handed back is
--     already out of it). The cashier only says what they COUNTED.
--   * Sales and refunds are tied to a shift by the DATABASE, not by the browser:
--     a trigger fills in the shift from the person's own open shift. The browser
--     never names a shift, so it cannot put cash on someone else's drawer.
--   * Shifts are required only where a branch has an active register. A branch
--     with no registers sells exactly as before, so nothing changes until a
--     register is created.
--   * One open shift per register and one per person at a time.
--   * A closed shift never changes (the later approval of a large difference only
--     sets who reviewed it). Mistakes are explained, never edited away.
--   * A difference between counted and expected needs a reason; one beyond the
--     register's limit is flagged for a manager to review.
--
-- Cash in/out, approvals, shift history and the printed report arrive in 5b.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('registers.view', 'View registers and shifts for branches you can access'),
  ('registers.manage', 'Create and edit registers, see every shift and expected cash, close any shift'),
  ('shifts.operate', 'Open and close your own register shift');

select private.grant_permission_to_system_roles('registers.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('registers.manage', array['owner', 'manager']);
select private.grant_permission_to_system_roles('shifts.operate', array['owner', 'manager', 'cashier']);

-- New businesses get the same permissions: seed_business_roles lists them by name.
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
      'registers.view', 'registers.manage', 'shifts.operate'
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
-- Tables
-- ---------------------------------------------------------------------------
create table public.registers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  name text not null check (char_length(name) between 2 and 60),
  is_active boolean not null default true,
  -- A difference between counted and expected cash beyond this needs a manager's review.
  variance_limit_cents bigint not null default 10000 check (variance_limit_cents >= 0),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id)
);
create unique index registers_name_key on public.registers (business_id, branch_id, lower(name));
create index registers_branch_idx on public.registers (business_id, branch_id);

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  register_id uuid not null,
  opened_by uuid not null,
  opened_at timestamptz not null default now(),
  opening_float_cents bigint not null check (opening_float_cents between 0 and 9999999999),
  status text not null default 'open' check (status in ('open', 'closed')),
  closed_by uuid,
  closed_at timestamptz,
  -- What the person counted, what the database expected at that moment, and the difference.
  counted_cents bigint check (counted_cents is null or counted_cents between 0 and 9999999999),
  expected_cents bigint,
  variance_cents bigint,
  variance_reason text check (variance_reason is null or char_length(variance_reason) between 1 and 200),
  closing_note text check (closing_note is null or char_length(closing_note) <= 500),
  -- Set at close when the difference is beyond the register's limit; a manager reviews it.
  review_required boolean not null default false,
  reviewed_by uuid,
  reviewed_at timestamptz,
  unique (id, business_id),
  foreign key (register_id, business_id) references public.registers (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id),
  check (
    (status = 'open' and closed_at is null and counted_cents is null)
    or (status = 'closed' and closed_at is not null and closed_by is not null
        and counted_cents is not null and expected_cents is not null and variance_cents is not null)
  ),
  check (variance_cents is null or variance_cents = counted_cents - expected_cents),
  check (variance_cents is null or variance_cents = 0 or variance_reason is not null)
);
-- One open shift per register, and one per person.
create unique index shifts_one_open_per_register on public.shifts (register_id) where status = 'open';
create unique index shifts_one_open_per_person on public.shifts (business_id, opened_by) where status = 'open';
create index shifts_branch_idx on public.shifts (business_id, branch_id, opened_at desc);

-- A closed shift cannot be reopened or rewritten. The only change allowed after
-- closing is a manager recording that they reviewed it.
create function private.protect_closed_shift() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Shifts are never deleted' using errcode = 'RO001';
  end if;
  if old.status = 'closed' then
    if (new.id, new.business_id, new.branch_id, new.register_id, new.opened_by, new.opened_at,
        new.opening_float_cents, new.status, new.closed_by, new.closed_at, new.counted_cents,
        new.expected_cents, new.variance_cents, new.variance_reason, new.closing_note,
        new.review_required)
       is distinct from
       (old.id, old.business_id, old.branch_id, old.register_id, old.opened_by, old.opened_at,
        old.opening_float_cents, old.status, old.closed_by, old.closed_at, old.counted_cents,
        old.expected_cents, old.variance_cents, old.variance_reason, old.closing_note,
        old.review_required) then
      raise exception 'A closed shift cannot be changed' using errcode = 'RO001';
    end if;
  elsif new.status = 'open' and (new.opening_float_cents is distinct from old.opening_float_cents
        or new.opened_by is distinct from old.opened_by or new.register_id is distinct from old.register_id) then
    raise exception 'An open shift can only be closed' using errcode = 'RO001';
  end if;
  return new;
end;
$$;
create trigger shifts_protect before update or delete on public.shifts
  for each row execute function private.protect_closed_shift();

-- ---------------------------------------------------------------------------
-- Sales and refunds belong to a shift
-- ---------------------------------------------------------------------------
-- Nullable: history from before registers existed, and branches without registers,
-- have no shift. Existing rows are untouched.
alter table public.sales add column shift_id uuid;
alter table public.sales add foreign key (shift_id, business_id) references public.shifts (id, business_id);
create index sales_shift_idx on public.sales (shift_id) where shift_id is not null;
alter table public.refunds add column shift_id uuid;
alter table public.refunds add foreign key (shift_id, business_id) references public.shifts (id, business_id);
create index refunds_shift_idx on public.refunds (shift_id) where shift_id is not null;

-- The shift is decided HERE, from the person doing it, never from the request.
-- Locking the shift row (FOR SHARE) makes a sale and the closing of its shift
-- take turns: closing waits for sales in progress, and a sale that starts after
-- the close sees no open shift.
create function private.assign_shift() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
  v_branch uuid;
  v_shift uuid;
  v_what text;
begin
  if tg_table_name = 'sales' then
    v_person := new.cashier_user_id;
    v_what := 'selling';
  else
    v_person := new.processed_by;
    v_what := 'refunding';
  end if;
  v_branch := new.branch_id;

  select id into v_shift from public.shifts
    where business_id = new.business_id and branch_id = v_branch
      and opened_by = v_person and status = 'open'
    for share;

  if v_shift is null and exists (
    select 1 from public.registers
    where business_id = new.business_id and branch_id = v_branch and is_active
  ) then
    raise exception 'Open your register before %', v_what using errcode = 'RO003';
  end if;

  new.shift_id := v_shift;
  return new;
end;
$$;
create trigger sales_assign_shift before insert on public.sales
  for each row execute function private.assign_shift();
create trigger refunds_assign_shift before insert on public.refunds
  for each row execute function private.assign_shift();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.registers enable row level security;
alter table public.shifts enable row level security;

create policy registers_select on public.registers
  for select to authenticated using (
    private.has_permission(business_id, 'registers.view')
    and private.has_branch_access(business_id, branch_id)
  );
-- A cashier sees their own shifts; people who manage registers see every shift at
-- the branches they can use.
create policy shifts_select on public.shifts
  for select to authenticated using (
    private.has_permission(business_id, 'registers.view')
    and private.has_branch_access(business_id, branch_id)
    and (opened_by = (select auth.uid()) or private.has_permission(business_id, 'registers.manage'))
  );

grant select on public.registers, public.shifts to authenticated;
grant all on public.registers, public.shifts to service_role;
revoke delete, truncate on public.shifts from service_role;

-- ---------------------------------------------------------------------------
-- What should be in the drawer
-- ---------------------------------------------------------------------------
create function public.shift_totals(p_business_id uuid, p_shift_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shift public.shifts;
  v_sales integer;
  v_sales_total bigint;
  v_cash_sales bigint;
  v_card_sales bigint;
  v_refunds integer;
  v_refunds_total bigint;
  v_cash_refunds bigint;
  v_card_refunds bigint;
begin
  select * into v_shift from public.shifts where id = p_shift_id and business_id = p_business_id;
  if not found then
    raise exception 'Shift not found' using errcode = 'RO002';
  end if;

  select count(*), coalesce(sum(total_cents), 0) into v_sales, v_sales_total
    from public.sales where shift_id = p_shift_id;
  select coalesce(sum(p.amount_cents) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount_cents) filter (where p.method = 'card'), 0)
    into v_cash_sales, v_card_sales
    from public.sale_payments p join public.sales s on s.id = p.sale_id
    where s.shift_id = p_shift_id;

  select count(*), coalesce(sum(paid_out_cents), 0) into v_refunds, v_refunds_total
    from public.refunds where shift_id = p_shift_id;
  select coalesce(sum(p.amount_cents) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount_cents) filter (where p.method = 'card'), 0)
    into v_cash_refunds, v_card_refunds
    from public.refund_payments p join public.refunds r on r.id = p.refund_id
    where r.shift_id = p_shift_id;

  return jsonb_build_object(
    'openingFloatCents', v_shift.opening_float_cents,
    'saleCount', v_sales,
    'salesTotalCents', v_sales_total,
    'cashSalesCents', v_cash_sales,
    'cardSalesCents', v_card_sales,
    'refundCount', v_refunds,
    'refundsPaidOutCents', v_refunds_total,
    'cashRefundsCents', v_cash_refunds,
    'cardRefundsCents', v_card_refunds,
    'expectedCashCents', v_shift.opening_float_cents + v_cash_sales - v_cash_refunds
  );
end;
$$;

revoke all on function public.shift_totals(uuid, uuid) from public, anon, authenticated;
grant execute on function public.shift_totals(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- open_shift
-- ---------------------------------------------------------------------------
create function public.open_shift(
  p_actor uuid,
  p_business_id uuid,
  p_register_id uuid,
  p_opening_float_cents bigint
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_register public.registers;
  v_other record;
  v_id uuid;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'shifts.operate') then
    raise exception 'You do not have permission to open a register' using errcode = 'RO001';
  end if;
  select * into v_register from public.registers
    where id = p_register_id and business_id = p_business_id;
  if not found then
    raise exception 'Register not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_register.branch_id, true);
  if not v_register.is_active then
    raise exception 'This register is switched off' using errcode = 'RO003';
  end if;
  if p_opening_float_cents is null or p_opening_float_cents < 0 or p_opening_float_cents > 9999999999 then
    raise exception 'Enter the cash in the drawer to start with (0 if it is empty)' using errcode = 'RO004';
  end if;

  -- Serialise two people opening the same register or the same person opening twice.
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':shift-open:' || p_register_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':shift-person:' || p_actor::text, 0));

  select s.id, p.full_name, r.name as register_name into v_other
    from public.shifts s
    join public.registers r on r.id = s.register_id
    left join public.profiles p on p.id = s.opened_by
    where s.business_id = p_business_id and s.opened_by = p_actor and s.status = 'open';
  if found then
    raise exception 'You already have % open. Close it before opening another.', v_other.register_name
      using errcode = 'RO003';
  end if;
  select s.id, p.full_name into v_other
    from public.shifts s left join public.profiles p on p.id = s.opened_by
    where s.register_id = p_register_id and s.status = 'open';
  if found then
    raise exception 'This register is already open%',
      case when v_other.full_name is not null then ' (opened by ' || v_other.full_name || ')' else '' end
      using errcode = 'RO003';
  end if;

  insert into public.shifts (business_id, branch_id, register_id, opened_by, opening_float_cents)
    values (p_business_id, v_register.branch_id, p_register_id, p_actor, p_opening_float_cents)
    returning id into v_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'shift.opened', 'shift', v_id::text,
            jsonb_build_object('register_id', p_register_id, 'register', v_register.name,
                               'branch_id', v_register.branch_id,
                               'opening_float_cents', p_opening_float_cents));

  return jsonb_build_object('shiftId', v_id, 'registerId', p_register_id,
                            'openingFloatCents', p_opening_float_cents);
end;
$$;

revoke all on function public.open_shift(uuid, uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.open_shift(uuid, uuid, uuid, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- close_shift
-- ---------------------------------------------------------------------------
-- The person who opened a shift closes it; someone with registers.manage may close
-- any shift (a forgotten one), and says why in the note.
create function public.close_shift(
  p_actor uuid,
  p_business_id uuid,
  p_shift_id uuid,
  p_counted_cents bigint,
  p_reason text,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift public.shifts;
  v_register public.registers;
  v_totals jsonb;
  v_expected bigint;
  v_variance bigint;
  v_reason text;
  v_note text;
  v_review boolean;
  v_forced boolean;
begin
  select * into v_shift from public.shifts
    where id = p_shift_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Shift not found' using errcode = 'RO002';
  end if;
  v_forced := v_shift.opened_by <> p_actor;
  if v_forced then
    if not private.user_has_permission(p_actor, p_business_id, 'registers.manage') then
      raise exception 'Only the person who opened this register, or a manager, can close it' using errcode = 'RO001';
    end if;
  elsif not private.user_has_permission(p_actor, p_business_id, 'shifts.operate') then
    raise exception 'You do not have permission to close a register' using errcode = 'RO001';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_shift.branch_id, true);
  if v_shift.status <> 'open' then
    raise exception 'This register is already closed' using errcode = 'RO003';
  end if;

  if p_counted_cents is null or p_counted_cents < 0 or p_counted_cents > 9999999999 then
    raise exception 'Enter the cash you counted' using errcode = 'RO004';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  v_note := nullif(btrim(p_note), '');
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;
  if v_forced and v_note is null then
    raise exception 'Say why you are closing someone else''s register' using errcode = 'RO004';
  end if;

  -- The FOR UPDATE above waited for any sale still in progress on this shift, so
  -- these totals include every sale that will ever belong to it.
  v_totals := public.shift_totals(p_business_id, p_shift_id);
  v_expected := (v_totals ->> 'expectedCashCents')::bigint;
  v_variance := p_counted_cents - v_expected;
  if v_variance <> 0 and v_reason is null then
    raise exception 'The count is % than expected. Give a reason for the difference.',
      case when v_variance < 0 then 'short' else 'over' end using errcode = 'RO004';
  end if;

  select * into v_register from public.registers where id = v_shift.register_id;
  v_review := abs(v_variance) > v_register.variance_limit_cents;

  update public.shifts set
    status = 'closed', closed_by = p_actor, closed_at = now(),
    counted_cents = p_counted_cents, expected_cents = v_expected, variance_cents = v_variance,
    variance_reason = case when v_variance = 0 then null else v_reason end,
    closing_note = v_note, review_required = v_review
  where id = p_shift_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'shift.closed', 'shift', p_shift_id::text,
            jsonb_build_object('register_id', v_shift.register_id, 'register', v_register.name,
                               'branch_id', v_shift.branch_id, 'counted_cents', p_counted_cents,
                               'expected_cents', v_expected, 'variance_cents', v_variance,
                               'review_required', v_review, 'forced', v_forced));

  return jsonb_build_object(
    'shiftId', p_shift_id,
    'countedCents', p_counted_cents,
    'expectedCents', v_expected,
    'varianceCents', v_variance,
    'reviewRequired', v_review,
    'forced', v_forced
  );
end;
$$;

revoke all on function public.close_shift(uuid, uuid, uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.close_shift(uuid, uuid, uuid, bigint, text, text) to service_role;
