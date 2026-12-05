-- Phase 5b: cash in and out, payouts, and manager review of a flagged close.
--
-- Cash can enter or leave a drawer without a sale or a refund: a float topped up,
-- a bag taken to the safe, a delivery driver paid. Each is recorded against the
-- open shift with a reason, and changes what the drawer SHOULD hold:
--
--   expected = opening float + cash taken for sales - cash paid back in refunds
--              + cash in - cash out (cash out and payouts)
--
-- Rules this migration enforces:
--   * A movement needs an OPEN shift, a positive amount and a reason.
--   * A cashier records cash in and out on their OWN open register only, and
--     money leaving the drawer (cash out or a payout) up to the register's
--     payout limit (default R200). Above the limit, only someone who manages
--     registers can record it, and the movement shows who approved it.
--   * A manager may record a movement on any open register at a branch they can
--     use (they are the approver).
--   * Movements are append-only: a mistake is put right with an opposite
--     movement and a reason, never by editing one.
--   * A close the database flagged for review (a difference beyond the register's
--     limit) is reviewed once by a manager, who may add a note. A manager
--     reviewing a shift they worked themselves is allowed but recorded as such.

-- ---------------------------------------------------------------------------
-- Settings and review columns
-- ---------------------------------------------------------------------------
alter table public.registers
  add column payout_limit_cents bigint not null default 20000 check (payout_limit_cents >= 0);

alter table public.shifts
  add column review_note text check (review_note is null or char_length(review_note) <= 500);

-- A review can be recorded once and then never changes; everything else about a
-- closed shift is still fixed. (Replaces the 5a function with the extra rule.)
create or replace function private.protect_closed_shift() returns trigger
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
    if old.reviewed_at is not null
       and (new.reviewed_by, new.reviewed_at, new.review_note)
           is distinct from (old.reviewed_by, old.reviewed_at, old.review_note) then
      raise exception 'A review cannot be changed' using errcode = 'RO001';
    end if;
  elsif new.status = 'open' and (new.opening_float_cents is distinct from old.opening_float_cents
        or new.opened_by is distinct from old.opened_by or new.register_id is distinct from old.register_id) then
    raise exception 'An open shift can only be closed' using errcode = 'RO001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Cash movements
-- ---------------------------------------------------------------------------
create table public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  shift_id uuid not null,
  -- cash_in: cash added to the drawer. cash_out: cash taken out (a safe drop).
  -- payout: cash paid out of the drawer for an expense.
  kind text not null check (kind in ('cash_in', 'cash_out', 'payout')),
  amount_cents bigint not null check (amount_cents between 1 and 9999999999),
  reason text not null check (char_length(reason) between 1 and 200),
  recorded_by uuid not null,
  -- Who authorised it: a manager recording it is its own approver; null for a
  -- cashier's movement within the register's payout limit.
  approved_by uuid,
  created_at timestamptz not null default now(),
  foreign key (shift_id, business_id) references public.shifts (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id)
);
create index cash_movements_shift_idx on public.cash_movements (shift_id, created_at);

create trigger cash_movements_immutable before update or delete on public.cash_movements
  for each row execute function private.forbid_mutation();

alter table public.cash_movements enable row level security;
-- Visible to whoever can see the shift (a cashier's own, or all for managers).
create policy cash_movements_select on public.cash_movements
  for select to authenticated using (
    exists (select 1 from public.shifts s where s.id = shift_id)
  );
grant select on public.cash_movements to authenticated;
grant all on public.cash_movements to service_role;
revoke update, delete, truncate on public.cash_movements from service_role;

-- ---------------------------------------------------------------------------
-- What should be in the drawer (now counting cash in and out)
-- ---------------------------------------------------------------------------
create or replace function public.shift_totals(p_business_id uuid, p_shift_id uuid) returns jsonb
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
  v_moves integer;
  v_cash_in bigint;
  v_cash_out bigint;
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

  select count(*),
         coalesce(sum(amount_cents) filter (where kind = 'cash_in'), 0),
         coalesce(sum(amount_cents) filter (where kind in ('cash_out', 'payout')), 0)
    into v_moves, v_cash_in, v_cash_out
    from public.cash_movements where shift_id = p_shift_id;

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
    'movementCount', v_moves,
    'cashInCents', v_cash_in,
    'cashOutCents', v_cash_out,
    'expectedCashCents',
      v_shift.opening_float_cents + v_cash_sales - v_cash_refunds + v_cash_in - v_cash_out
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- record_cash_movement
-- ---------------------------------------------------------------------------
create function public.record_cash_movement(
  p_actor uuid,
  p_business_id uuid,
  p_shift_id uuid,
  p_kind text,
  p_amount_cents bigint,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift public.shifts;
  v_register public.registers;
  v_manager boolean;
  v_reason text;
  v_id uuid;
  v_approver uuid;
begin
  -- FOR SHARE: a movement and the close of its shift take turns, so the close
  -- always sees every movement that will ever belong to the shift.
  select * into v_shift from public.shifts
    where id = p_shift_id and business_id = p_business_id
    for share;
  if not found then
    raise exception 'Shift not found' using errcode = 'RO002';
  end if;
  v_manager := private.user_has_permission(p_actor, p_business_id, 'registers.manage');
  if v_shift.opened_by = p_actor then
    if not private.user_has_permission(p_actor, p_business_id, 'shifts.operate') then
      raise exception 'You do not have permission to record cash' using errcode = 'RO001';
    end if;
  elsif not v_manager then
    raise exception 'You can only record cash on your own register' using errcode = 'RO001';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_shift.branch_id, true);
  if v_shift.status <> 'open' then
    raise exception 'This register is closed, so cash cannot be recorded on it' using errcode = 'RO003';
  end if;

  if p_kind is null or p_kind not in ('cash_in', 'cash_out', 'payout') then
    raise exception 'Choose cash in, cash out or a payout' using errcode = 'RO004';
  end if;
  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 9999999999 then
    raise exception 'Enter an amount above zero' using errcode = 'RO004';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if v_reason is null then
    raise exception 'Give a reason' using errcode = 'RO004';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;

  select * into v_register from public.registers where id = v_shift.register_id;
  -- Money leaving the drawer above the register's limit needs a manager.
  if p_kind in ('cash_out', 'payout') and not v_manager and p_amount_cents > v_register.payout_limit_cents then
    raise exception 'Amounts above R% need a manager to record them',
      to_char(v_register.payout_limit_cents / 100.0, 'FM999999990.00') using errcode = 'RO001';
  end if;
  v_approver := case when v_manager then p_actor else null end;

  insert into public.cash_movements (
    business_id, branch_id, shift_id, kind, amount_cents, reason, recorded_by, approved_by
  ) values (
    p_business_id, v_shift.branch_id, p_shift_id, p_kind, p_amount_cents, v_reason, p_actor, v_approver
  ) returning id into v_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'cash.recorded', 'cash_movement', v_id::text,
            jsonb_build_object('shift_id', p_shift_id, 'register', v_register.name,
                               'branch_id', v_shift.branch_id, 'kind', p_kind,
                               'amount_cents', p_amount_cents, 'reason', v_reason,
                               'approved_by', v_approver, 'on_behalf', v_shift.opened_by <> p_actor));

  return jsonb_build_object('movementId', v_id, 'kind', p_kind, 'amountCents', p_amount_cents);
end;
$$;

revoke all on function public.record_cash_movement(uuid, uuid, uuid, text, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_cash_movement(uuid, uuid, uuid, text, bigint, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- review_shift
-- ---------------------------------------------------------------------------
create function public.review_shift(
  p_actor uuid,
  p_business_id uuid,
  p_shift_id uuid,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift public.shifts;
  v_note text;
  v_own boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'registers.manage') then
    raise exception 'Only a manager can review a register' using errcode = 'RO001';
  end if;
  select * into v_shift from public.shifts
    where id = p_shift_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Shift not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_shift.branch_id, true);
  if v_shift.status <> 'closed' or not v_shift.review_required then
    raise exception 'This register does not need a review' using errcode = 'RO003';
  end if;
  if v_shift.reviewed_at is not null then
    raise exception 'This register was already reviewed' using errcode = 'RO003';
  end if;
  v_note := nullif(btrim(p_note), '');
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  -- Reviewing a shift you worked yourself is allowed (a sole owner has no one else),
  -- but it is recorded as such.
  v_own := p_actor = v_shift.opened_by or p_actor = v_shift.closed_by;

  update public.shifts
    set reviewed_by = p_actor, reviewed_at = now(), review_note = v_note
    where id = p_shift_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'shift.reviewed', 'shift', p_shift_id::text,
            jsonb_build_object('branch_id', v_shift.branch_id, 'variance_cents', v_shift.variance_cents,
                               'own_shift', v_own));

  return jsonb_build_object('shiftId', p_shift_id, 'ownShift', v_own);
end;
$$;

revoke all on function public.review_shift(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.review_shift(uuid, uuid, uuid, text) to service_role;
