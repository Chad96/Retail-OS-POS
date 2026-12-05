-- Phase 4c: refunds and exchanges (credit notes).
--
-- A completed sale never changes. A mistake or a return is put right by a
-- refund: a NEW record linked to the sale, which in South Africa is a credit
-- note (it reduces the VAT on the original tax invoice), so refunds have their
-- own gap-free numbers (CN-000001, ...).
--
-- Rules this migration enforces:
--   * The database is the authority. create_refund works out every amount
--     itself; the browser only says WHICH lines and HOW MANY, and how the money
--     goes back. It cannot name an amount.
--   * A refund returns what the customer actually paid. A line refunded in
--     parts is worked out CUMULATIVELY (round(total x quantity-so-far / sold)),
--     so several partial refunds add up to exactly the line total, never a cent
--     more, and refunding the whole line gives back exactly what was paid.
--   * Nothing can be refunded more than once: the quantity still refundable is
--     what was sold minus what earlier refunds took back.
--   * Card refunds are limited to what was paid by card on that sale (less card
--     refunds already made), and need the card terminal's reference: we never
--     claim a card refund succeeded without it. Cash is rounded to 5 cents when
--     the whole refund goes back in cash, as for a cash sale.
--   * Returned items go back into branch stock (a 'refund' movement) unless the
--     person says they are damaged; the refund records which.
--   * Refunds are immutable too: no update, no delete, for anyone.
--   * Sending the same refund twice (a retry, a double click) returns the first
--     one and refunds nothing twice.
--   * Only owners and managers refund (the sales.refund permission, seeded in
--     the sales migration).
--
-- An "exchange" is a refund marked kind = 'exchange'; the till then rings up the
-- replacement as an ordinary sale that points back to the credit note in its
-- note. (Netting the two into one settlement is a later refinement.)

-- ---------------------------------------------------------------------------
-- Credit note numbers: the same per-business series table as invoices
-- ---------------------------------------------------------------------------
alter table public.invoice_series
  add column credit_prefix text not null default 'CN' check (credit_prefix ~ '^[A-Z0-9-]{1,10}$'),
  add column next_credit_number bigint not null default 1 check (next_credit_number >= 1);

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  -- Where the goods came back and the money went out (may differ from the sale's branch).
  branch_id uuid not null,
  sale_id uuid not null,
  credit_number text not null,
  credit_seq bigint not null,
  kind text not null default 'refund' check (kind in ('refund', 'exchange')),
  processed_by uuid not null,
  reason text not null check (char_length(reason) between 1 and 200),
  note text check (note is null or char_length(note) <= 500),
  item_count integer not null check (item_count > 0),
  -- All amounts are VAT-inclusive cents.
  total_cents bigint not null check (total_cents >= 0),
  vat_cents bigint not null check (vat_cents >= 0),
  -- Cash rounding to 5 cents (may be negative); paid_out = total + rounding.
  rounding_cents integer not null default 0 check (rounding_cents between -2 and 2),
  paid_out_cents bigint not null check (paid_out_cents >= 0),
  idempotency_key text not null check (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$'),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  check (paid_out_cents = total_cents + rounding_cents),
  foreign key (sale_id, business_id) references public.sales (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id)
);
create unique index refunds_credit_number_key on public.refunds (business_id, credit_number);
create unique index refunds_credit_seq_key on public.refunds (business_id, credit_seq);
create unique index refunds_idempotency_key on public.refunds (business_id, idempotency_key);
create index refunds_sale_idx on public.refunds (sale_id);
create index refunds_branch_idx on public.refunds (business_id, branch_id, created_at desc);

create table public.refund_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  refund_id uuid not null,
  sale_item_id uuid not null references public.sale_items (id),
  line_no integer not null check (line_no >= 1),
  quantity numeric(14, 3) not null check (quantity > 0),
  total_cents bigint not null check (total_cents >= 0),
  vat_cents bigint not null check (vat_cents >= 0),
  -- True when the items went back into stock; false for damaged goods or items
  -- that do not track stock.
  restocked boolean not null,
  unique (refund_id, sale_item_id),
  foreign key (refund_id, business_id) references public.refunds (id, business_id)
);
create index refund_items_sale_item_idx on public.refund_items (sale_item_id);

create table public.refund_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  refund_id uuid not null,
  method text not null check (method in ('cash', 'card')),
  amount_cents bigint not null check (amount_cents > 0),
  -- Card only: the terminal's confirmation of the refund.
  reference text check (reference is null or char_length(reference) between 1 and 100),
  created_at timestamptz not null default now(),
  check (method = 'cash' or reference is not null),
  foreign key (refund_id, business_id) references public.refunds (id, business_id)
);
create index refund_payments_refund_idx on public.refund_payments (refund_id);

-- Refunds are history: they never change.
create trigger refunds_immutable before update or delete on public.refunds
  for each row execute function private.forbid_mutation();
create trigger refund_items_immutable before update or delete on public.refund_items
  for each row execute function private.forbid_mutation();
create trigger refund_payments_immutable before update or delete on public.refund_payments
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.refunds enable row level security;
alter table public.refund_items enable row level security;
alter table public.refund_payments enable row level security;

create policy refunds_select on public.refunds
  for select to authenticated using (
    private.has_permission(business_id, 'sales.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy refund_items_select on public.refund_items
  for select to authenticated using (
    exists (select 1 from public.refunds r where r.id = refund_id)
  );
create policy refund_payments_select on public.refund_payments
  for select to authenticated using (
    exists (select 1 from public.refunds r where r.id = refund_id)
  );

grant select on public.refunds, public.refund_items, public.refund_payments to authenticated;
grant all on public.refunds, public.refund_items, public.refund_payments to service_role;
revoke update, delete, truncate on public.refunds, public.refund_items, public.refund_payments
  from service_role;

-- ---------------------------------------------------------------------------
-- create_refund
-- ---------------------------------------------------------------------------

-- p_items:    [{"lineNo": 1, "quantity": 2, "restock": true}, ...]
--             lineNo is the line on the sale; restock false = damaged, not back in stock
-- p_payments: how the money goes back. [{"method": "cash"},
--              {"method": "card", "amountCents": 2500, "reference": "REFUND-123"}]
--             The cash amount is never named: it is whatever the cards do not cover.
create function public.create_refund(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_sale_id uuid,
  p_key text,
  p_kind text,
  p_reason text,
  p_note text,
  p_items jsonb,
  p_payments jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.refunds;
  v_sale public.sales;
  v_item jsonb;
  v_pay jsonb;
  v_si record;
  v_refund_id uuid := gen_random_uuid();
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_n integer;
  v_i integer;
  v_seen integer[] := '{}';
  v_line_no integer;
  v_qty numeric;
  v_restock boolean;
  v_before numeric;
  v_cum_before bigint;
  v_cum_after bigint;
  v_line_total bigint;
  v_vat_before bigint;
  v_vat_after bigint;
  v_line_vat bigint;
  v_total bigint := 0;
  v_vat bigint := 0;
  v_rounding bigint := 0;
  v_paid_out bigint;
  v_reason text;
  -- payments
  v_method text;
  v_cash_count integer := 0;
  v_card_total bigint := 0;
  v_card_count integer := 0;
  v_cash_due bigint;
  v_card_paid bigint;
  v_card_refunded bigint;
  -- results
  v_seq bigint;
  v_prefix text;
  v_credit text;
  v_restocked boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'sales.refund') then
    raise exception 'You do not have permission to refund sales' using errcode = 'RO001';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, p_branch_id, true);

  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,100}$' then
    raise exception 'The refund needs a unique reference of 8-100 letters, numbers, - or _' using errcode = 'RO004';
  end if;
  if p_kind is null or p_kind not in ('refund', 'exchange') then
    raise exception 'A refund must be a refund or an exchange' using errcode = 'RO004';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if v_reason is null then
    raise exception 'Give a reason for the refund' using errcode = 'RO004';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;
  if p_note is not null and char_length(p_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  -- The same refund sent twice (retry, double click) must not pay out twice.
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':refund:' || p_key, 0));
  select * into v_existing from public.refunds
    where business_id = p_business_id and idempotency_key = p_key;
  if found then
    if v_existing.processed_by <> p_actor or v_existing.sale_id <> p_sale_id then
      raise exception 'That refund reference was already used' using errcode = 'RO003';
    end if;
    return jsonb_build_object(
      'refundId', v_existing.id,
      'creditNumber', v_existing.credit_number,
      'saleId', v_existing.sale_id,
      'totalCents', v_existing.total_cents,
      'vatCents', v_existing.vat_cents,
      'roundingCents', v_existing.rounding_cents,
      'paidOutCents', v_existing.paid_out_cents,
      'replayed', true
    );
  end if;

  -- One refund at a time per sale, so two people cannot both refund the same items.
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':refund-sale:' || p_sale_id::text, 0));
  select * into v_sale from public.sales where id = p_sale_id and business_id = p_business_id;
  if not found then
    raise exception 'Sale not found' using errcode = 'RO002';
  end if;

  -- ---- Lines ----------------------------------------------------------------
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Choose at least one item to refund' using errcode = 'RO004';
  end if;
  v_n := jsonb_array_length(p_items);
  if v_n < 1 or v_n > 100 then
    raise exception 'A refund needs between 1 and 100 lines' using errcode = 'RO004';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item -> 'lineNo') is distinct from 'number'
       or (v_item ->> 'lineNo')::numeric <> trunc((v_item ->> 'lineNo')::numeric) then
      raise exception 'One of the lines is not valid' using errcode = 'RO004';
    end if;
    v_line_no := (v_item ->> 'lineNo')::integer;
    if v_line_no = any (v_seen) then
      raise exception 'The same line is on the refund twice. Change its quantity instead.' using errcode = 'RO004';
    end if;
    v_seen := v_seen || v_line_no;

    if jsonb_typeof(v_item -> 'quantity') is distinct from 'number' then
      raise exception 'Enter a quantity for every line' using errcode = 'RO004';
    end if;
    v_qty := (v_item ->> 'quantity')::numeric;
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty, 3) then
      raise exception 'Quantities must be above zero, with at most 3 decimals' using errcode = 'RO004';
    end if;
    if v_item ? 'restock' and jsonb_typeof(v_item -> 'restock') is distinct from 'boolean' then
      raise exception 'Say whether the items go back into stock' using errcode = 'RO004';
    end if;
    v_restock := coalesce((v_item ->> 'restock')::boolean, true);

    select * into v_si from public.sale_items
      where sale_id = p_sale_id and business_id = p_business_id and line_no = v_line_no;
    if not found then
      raise exception 'That line is not on this sale' using errcode = 'RO002';
    end if;

    select coalesce(sum(quantity), 0) into v_before from public.refund_items
      where sale_item_id = v_si.id;
    if v_qty > v_si.quantity - v_before then
      raise exception 'Only % of % can still be refunded',
        trim_scale(v_si.quantity - v_before), v_si.description using errcode = 'RO003';
    end if;

    -- What was paid for the quantity refunded so far, and after this refund. The
    -- difference is this refund's share; the last unit takes exactly what is left.
    v_cum_before := round(v_si.total_cents::numeric * v_before / v_si.quantity)::bigint;
    v_cum_after := round(v_si.total_cents::numeric * (v_before + v_qty) / v_si.quantity)::bigint;
    v_line_total := v_cum_after - v_cum_before;
    -- The VAT inside those amounts, never more than the line carried.
    v_vat_before := least(private.vat_portion(v_cum_before, v_si.vat_rate_bps), v_si.vat_cents);
    v_vat_after := least(private.vat_portion(v_cum_after, v_si.vat_rate_bps), v_si.vat_cents);
    v_line_vat := v_vat_after - v_vat_before;

    v_lines := v_lines || jsonb_build_object(
      'saleItemId', v_si.id,
      'lineNo', v_si.line_no,
      'variantId', v_si.variant_id,
      'quantity', v_qty,
      'totalCents', v_line_total,
      'vatCents', v_line_vat,
      'restock', v_restock and v_si.tracks_stock
    );
    v_total := v_total + v_line_total;
    v_vat := v_vat + v_line_vat;
  end loop;

  -- ---- How the money goes back ---------------------------------------------
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) > 6 then
    raise exception 'The payout is not valid' using errcode = 'RO004';
  end if;
  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_method := v_pay ->> 'method';
    if v_method = 'cash' then
      v_cash_count := v_cash_count + 1;
    elsif v_method = 'card' then
      if jsonb_typeof(v_pay -> 'amountCents') is distinct from 'number'
         or (v_pay ->> 'amountCents')::numeric <> trunc((v_pay ->> 'amountCents')::numeric)
         or (v_pay ->> 'amountCents')::numeric <= 0
         or (v_pay ->> 'amountCents')::numeric > 9999999999 then
        raise exception 'Enter the card amount' using errcode = 'RO004';
      end if;
      if nullif(btrim(v_pay ->> 'reference'), '') is null or char_length(v_pay ->> 'reference') > 100 then
        raise exception 'Enter the reference shown on the card terminal for the refund' using errcode = 'RO004';
      end if;
      v_card_total := v_card_total + (v_pay ->> 'amountCents')::bigint;
      v_card_count := v_card_count + 1;
    else
      raise exception 'A refund must go back as cash or card' using errcode = 'RO004';
    end if;
  end loop;
  if v_cash_count > 1 then
    raise exception 'Give the cash refund once' using errcode = 'RO004';
  end if;

  -- Cash is rounded to 5 cents only when the whole refund goes back in cash.
  if v_card_count = 0 and v_cash_count = 1 then
    v_rounding := private.round_to_5_cents(v_total) - v_total;
  end if;
  v_paid_out := v_total + v_rounding;

  if v_card_total > v_paid_out then
    raise exception 'The card refunds are more than the amount being refunded' using errcode = 'RO004';
  end if;
  v_cash_due := v_paid_out - v_card_total;
  if v_cash_due > 0 and v_cash_count = 0 then
    raise exception 'The refund is not fully paid out: % cents more must go back as cash', v_cash_due
      using errcode = 'RO004';
  end if;
  if v_cash_due = 0 and v_cash_count = 1 then
    raise exception '%', case when v_card_count = 0
        then 'Nothing is due after rounding, so no cash goes back'
        else 'No cash is needed: the card refunds cover the whole amount' end
      using errcode = 'RO004';
  end if;

  -- Card money only goes back to cards that paid: no more than was paid by card
  -- on this sale, less card refunds already made.
  if v_card_total > 0 then
    select coalesce(sum(amount_cents), 0) into v_card_paid from public.sale_payments
      where sale_id = p_sale_id and method = 'card';
    select coalesce(sum(rp.amount_cents), 0) into v_card_refunded
      from public.refund_payments rp
      join public.refunds r on r.id = rp.refund_id
      where r.sale_id = p_sale_id and rp.method = 'card';
    if v_card_total > v_card_paid - v_card_refunded then
      raise exception 'Only % cents can still go back to a card for this sale', v_card_paid - v_card_refunded
        using errcode = 'RO003';
    end if;
  end if;

  -- ---- Stock: put returned items back in a fixed order (no deadlocks) --------
  for v_i in select i from generate_series(1, jsonb_array_length(v_lines)) i
      order by (v_lines -> (i - 1) ->> 'variantId') loop
    v_line := v_lines -> (v_i - 1);
    if (v_line ->> 'restock')::boolean then
      perform private.apply_stock_movement(
        p_actor, p_business_id, p_branch_id, (v_line ->> 'variantId')::uuid,
        (v_line ->> 'quantity')::numeric, 'refund', null, null, 'refund', v_refund_id, true
      );
    end if;
  end loop;

  -- ---- Credit note number: taken last, inside this transaction (gap-free) ------
  insert into public.invoice_series (business_id) values (p_business_id)
    on conflict (business_id) do nothing;
  update public.invoice_series set next_credit_number = next_credit_number + 1
    where business_id = p_business_id
    returning credit_prefix, next_credit_number - 1 into v_prefix, v_seq;
  v_credit := v_prefix || '-' || lpad(v_seq::text, 6, '0');

  -- ---- Store the refund -------------------------------------------------------
  insert into public.refunds (
    id, business_id, branch_id, sale_id, credit_number, credit_seq, kind, processed_by, reason,
    note, item_count, total_cents, vat_cents, rounding_cents, paid_out_cents, idempotency_key
  ) values (
    v_refund_id, p_business_id, p_branch_id, p_sale_id, v_credit, v_seq, p_kind, p_actor, v_reason,
    nullif(btrim(p_note), ''), jsonb_array_length(v_lines), v_total, v_vat, v_rounding, v_paid_out, p_key
  );

  for v_i in 1 .. jsonb_array_length(v_lines) loop
    v_line := v_lines -> (v_i - 1);
    v_restocked := (v_line ->> 'restock')::boolean;
    insert into public.refund_items (
      business_id, refund_id, sale_item_id, line_no, quantity, total_cents, vat_cents, restocked
    ) values (
      p_business_id, v_refund_id, (v_line ->> 'saleItemId')::uuid, (v_line ->> 'lineNo')::integer,
      (v_line ->> 'quantity')::numeric, (v_line ->> 'totalCents')::bigint,
      (v_line ->> 'vatCents')::bigint, v_restocked
    );
  end loop;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    if v_pay ->> 'method' = 'cash' then
      insert into public.refund_payments (business_id, refund_id, method, amount_cents)
        values (p_business_id, v_refund_id, 'cash', v_cash_due);
    else
      insert into public.refund_payments (business_id, refund_id, method, amount_cents, reference)
        values (p_business_id, v_refund_id, 'card', (v_pay ->> 'amountCents')::bigint,
                btrim(v_pay ->> 'reference'));
    end if;
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'sale.refunded', 'refund', v_refund_id::text,
            jsonb_build_object('credit_number', v_credit, 'sale_id', p_sale_id,
                               'invoice_number', v_sale.invoice_number, 'branch_id', p_branch_id,
                               'kind', p_kind, 'total_cents', v_total, 'reason', v_reason));

  return jsonb_build_object(
    'refundId', v_refund_id,
    'creditNumber', v_credit,
    'saleId', p_sale_id,
    'totalCents', v_total,
    'vatCents', v_vat,
    'roundingCents', v_rounding,
    'paidOutCents', v_paid_out,
    'replayed', false
  );
end;
$$;

revoke all on function public.create_refund(uuid, uuid, uuid, uuid, text, text, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_refund(uuid, uuid, uuid, uuid, text, text, text, text, jsonb, jsonb)
  to service_role;
