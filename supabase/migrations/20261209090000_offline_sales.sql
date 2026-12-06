-- Phase 9b: offline cash sales.
--
-- A till that has lost its connection can keep selling for cash. The sale is kept on the
-- device and sent here later; this migration is the server side of that.
--
-- The rules (approved plan):
--   * The server still works out every total. It prices an offline sale from the catalogue
--     snapshot the till held (verified: the snapshot is recorded, belongs to this business
--     and to this person, was downloaded before the sale, and was not older than the owner
--     allows when the sale was made) and records any difference from today's prices,
--     VAT rates, availability and stock as a CONFLICT for a manager, instead of silently
--     changing what the customer paid.
--   * Cash only, no discounts, no customer, no loyalty reward: those stay online-only.
--   * The invoice number is given when the sale arrives here (gap-free, as always); the
--     till shows a provisional receipt with a local reference until then.
--   * A sale is dated when it was made (the till's clock, kept within a few minutes of
--     the server's), so reports put it on the right day.
--   * A sale sent twice is recorded once. A retry long after the snapshot has aged still
--     returns the original sale.
--   * Nothing here deletes or changes a sale. offline_sales only adds the facts about
--     where it came from and what needs reviewing.

-- ---------------------------------------------------------------------------
-- create_sale, now able to price an offline sale from a verified snapshot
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
  -- Offline sales (Phase 9b): the prices and VAT rates the till used, set only by
  -- create_offline_sale inside its own transaction.
  v_offline jsonb := nullif(current_setting('retailos.offline_prices', true), '')::jsonb;
  v_sold_at timestamptz := nullif(current_setting('retailos.offline_sold_at', true), '')::timestamptz;
  v_price bigint;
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
    if v_offline is not null then
      -- An offline sale was priced from the catalogue the till held. The price and VAT rate
      -- come from that snapshot (which the caller has verified), never from the request.
      -- An item that has since stopped being sold is still recorded: the customer has it.
      if not (v_offline ? (v_variant::text)) then
        raise exception 'One of the items was not in the catalogue the till used' using errcode = 'RO004';
      end if;
      v_price := (v_offline -> v_variant::text ->> 'priceCents')::bigint;
      v_rate := (v_offline -> v_variant::text ->> 'rateBps')::integer;
    else
      if not v_row.is_active or not v_row.product_active then
        raise exception '% is no longer for sale',
          btrim(v_row.product_name || ' ' || v_row.variant_name) using errcode = 'RO003';
      end if;

      v_rate := private.current_rate_bps(p_business_id, v_row.tax_category_id);
      if v_rate is null then
        raise exception 'There is no VAT rate in force for %', v_row.tax_name using errcode = 'RO003';
      end if;
      v_price := v_row.selling_price_cents;
    end if;

    -- round(price * quantity), half up, in whole cents
    v_gross := round(v_price * v_qty)::bigint;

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
      'unitPriceCents', v_price,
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
    change_cents, discount_reason, note, idempotency_key, created_at
  ) values (
    v_sale_id, p_business_id, p_branch_id, v_invoice, v_seq, p_actor, v_n,
    v_subtotal, v_discount_total, v_total, v_vat, v_rounding, v_due,
    v_change, v_sale_reason, nullif(btrim(p_note), ''), p_key, coalesce(v_sold_at, now())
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
-- What came from where: one row per offline sale
-- ---------------------------------------------------------------------------
create table public.offline_sales (
  sale_id uuid primary key,
  business_id uuid not null,
  branch_id uuid not null,
  device_id text not null check (device_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  local_ref text not null check (local_ref ~ '^[A-Za-z0-9_-]{4,40}$'),
  snapshot_id uuid not null,
  -- When the sale was made, by the till's clock.
  sold_at timestamptz not null,
  synced_at timestamptz not null default now(),
  -- Differences from today's prices, VAT, availability and stock (see create_offline_sale).
  conflicts jsonb not null default '[]'::jsonb,
  status text not null default 'synced' check (status in ('synced', 'needs_review', 'reviewed')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  foreign key (sale_id, business_id) references public.sales (id, business_id),
  foreign key (snapshot_id, business_id) references public.catalogue_snapshots (id, business_id),
  check (status = 'synced' and jsonb_array_length(conflicts) = 0
         or status <> 'synced' and jsonb_array_length(conflicts) > 0),
  check ((status = 'reviewed') = (reviewed_at is not null))
);
create unique index offline_sales_device_ref_key
  on public.offline_sales (business_id, device_id, local_ref);
create index offline_sales_review_idx on public.offline_sales (business_id, branch_id, synced_at desc)
  where status = 'needs_review';

-- Only the review fields may change, and a row is never deleted.
create function private.guard_offline_sale() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Offline sale records are never deleted' using errcode = 'RO003';
  end if;
  if (new.sale_id, new.business_id, new.branch_id, new.device_id, new.local_ref, new.snapshot_id,
      new.sold_at, new.synced_at, new.conflicts)
     is distinct from
     (old.sale_id, old.business_id, old.branch_id, old.device_id, old.local_ref, old.snapshot_id,
      old.sold_at, old.synced_at, old.conflicts) then
    raise exception 'An offline sale record cannot be rewritten' using errcode = 'RO003';
  end if;
  return new;
end;
$$;
create trigger offline_sales_guard before update or delete on public.offline_sales
  for each row execute function private.guard_offline_sale();

alter table public.offline_sales enable row level security;
create policy offline_sales_select on public.offline_sales
  for select to authenticated using (
    private.has_permission(business_id, 'sales.view')
    and private.has_branch_access(business_id, branch_id)
  );
grant select on public.offline_sales to authenticated;
grant all on public.offline_sales to service_role;
revoke delete, truncate on public.offline_sales from service_role;

-- ---------------------------------------------------------------------------
-- create_offline_sale: verify, price from the snapshot, record, and note differences
-- ---------------------------------------------------------------------------
create function public.create_offline_sale(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_key text,
  p_snapshot_id uuid,
  p_sold_at timestamptz,
  p_device_id text,
  p_local_ref text,
  p_items jsonb,
  p_cash_tendered_cents bigint
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.sales;
  v_os public.offline_sales;
  v_snapshot public.catalogue_snapshots;
  v_data jsonb;
  v_max_age integer;
  v_prices jsonb := '{}'::jsonb;
  v_item jsonb;
  v_variant uuid;
  v_snap_item jsonb;
  v_live record;
  v_live_rate integer;
  v_conflicts jsonb := '[]'::jsonb;
  v_result jsonb;
  v_sale_id uuid;
  v_neg jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'sales.create') then
    raise exception 'You do not have permission to ring up sales' using errcode = 'RO001';
  end if;
  if p_device_id is null or p_device_id !~ '^[A-Za-z0-9_-]{8,64}$'
     or p_local_ref is null or p_local_ref !~ '^[A-Za-z0-9_-]{4,40}$' then
    raise exception 'The offline sale is missing its device reference' using errcode = 'RO004';
  end if;
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{8,100}$' then
    raise exception 'The sale needs a unique reference of 8-100 letters, numbers, - or _' using errcode = 'RO004';
  end if;

  -- A sale already recorded is simply returned, however old the snapshot has become since.
  perform pg_advisory_xact_lock(hashtextextended(p_business_id::text || ':' || p_key, 0));
  select * into v_existing from public.sales
    where business_id = p_business_id and idempotency_key = p_key;
  if found then
    select * into v_os from public.offline_sales where sale_id = v_existing.id;
    if v_existing.cashier_user_id <> p_actor or v_existing.branch_id <> p_branch_id or not found then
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
      'replayed', true,
      'status', v_os.status,
      'conflicts', v_os.conflicts,
      'soldAt', v_os.sold_at
    );
  end if;

  -- The snapshot the till used must be a real one, from this business and this person.
  select * into v_snapshot from public.catalogue_snapshots
    where id = p_snapshot_id and business_id = p_business_id;
  if not found or v_snapshot.taken_by <> p_actor then
    raise exception 'The catalogue this sale used is not recognised' using errcode = 'RO003';
  end if;
  select offline_snapshot_max_age_days into v_max_age
    from public.business_settings where business_id = p_business_id;
  v_max_age := coalesce(v_max_age, 7);

  if p_sold_at is null
     or p_sold_at > now() + interval '10 minutes'
     or p_sold_at < v_snapshot.taken_at - interval '10 minutes' then
    raise exception 'The sale time is not valid (check the till''s clock)' using errcode = 'RO004';
  end if;
  if p_sold_at - v_snapshot.taken_at > make_interval(days => v_max_age) then
    raise exception 'The catalogue was older than your business allows when this sale was made'
      using errcode = 'RO003';
  end if;
  if p_cash_tendered_cents is null or p_cash_tendered_cents < 0 or p_cash_tendered_cents > 9999999999 then
    raise exception 'Enter the cash handed over' using errcode = 'RO004';
  end if;

  -- Items: only a variant and a quantity. Prices come from the snapshot, never the till.
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'A sale needs between 1 and 100 lines' using errcode = 'RO004';
  end if;
  select data into v_data from public.catalogue_snapshot_data
    where business_id = p_business_id and content_hash = v_snapshot.content_hash;

  for v_item in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_item) k where k not in ('variantId', 'quantity')) then
      raise exception 'An offline sale item can only have an item and a quantity' using errcode = 'RO004';
    end if;
    begin
      v_variant := (v_item ->> 'variantId')::uuid;
    exception when invalid_text_representation then
      raise exception 'One of the items is not valid' using errcode = 'RO004';
    end;
    select e into v_snap_item from jsonb_array_elements(v_data) e
      where e ->> 'variantId' = v_variant::text;
    if v_snap_item is null then
      raise exception 'One of the items was not in the catalogue the till used' using errcode = 'RO004';
    end if;
    v_prices := v_prices || jsonb_build_object(v_variant::text, jsonb_build_object(
      'priceCents', (v_snap_item ->> 'priceCents')::bigint,
      'rateBps', (v_snap_item ->> 'rateBps')::integer));
  end loop;

  -- Price the sale with the same rules as any other sale, from the snapshot.
  perform set_config('retailos.offline_prices', v_prices::text, true);
  perform set_config('retailos.offline_sold_at', p_sold_at::text, true);
  v_result := public.create_sale(
    p_actor, p_business_id, p_branch_id, p_key, p_items, null,
    jsonb_build_array(jsonb_build_object('method', 'cash', 'tenderedCents', p_cash_tendered_cents)),
    'Offline sale ' || p_local_ref
  );
  perform set_config('retailos.offline_prices', '', true);
  perform set_config('retailos.offline_sold_at', '', true);
  v_sale_id := (v_result ->> 'saleId')::uuid;

  -- What is different from today?
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_variant := (v_item ->> 'variantId')::uuid;
    select v.selling_price_cents, v.is_active and p.is_active as for_sale, p.tax_category_id,
           btrim(p.name || case when v.name = '' then '' else ' - ' || v.name end) as description
      into v_live
      from public.product_variants v
      join public.products p on p.id = v.product_id and p.business_id = v.business_id
      where v.id = v_variant and v.business_id = p_business_id;
    v_live_rate := private.current_rate_bps(p_business_id, v_live.tax_category_id);
    if (v_prices -> v_variant::text ->> 'priceCents')::bigint <> v_live.selling_price_cents then
      v_conflicts := v_conflicts || jsonb_build_object(
        'kind', 'price_changed', 'variantId', v_variant, 'description', v_live.description,
        'soldCents', (v_prices -> v_variant::text ->> 'priceCents')::bigint,
        'currentCents', v_live.selling_price_cents);
    end if;
    if v_live_rate is not null
       and (v_prices -> v_variant::text ->> 'rateBps')::integer <> v_live_rate then
      v_conflicts := v_conflicts || jsonb_build_object(
        'kind', 'rate_changed', 'variantId', v_variant, 'description', v_live.description,
        'soldBps', (v_prices -> v_variant::text ->> 'rateBps')::integer,
        'currentBps', v_live_rate);
    end if;
    if not v_live.for_sale then
      v_conflicts := v_conflicts || jsonb_build_object(
        'kind', 'no_longer_for_sale', 'variantId', v_variant, 'description', v_live.description);
    end if;
  end loop;
  for v_neg in select * from jsonb_array_elements(v_result -> 'negativeStock') loop
    v_conflicts := v_conflicts || jsonb_build_object(
      'kind', 'stock_recount', 'variantId', v_neg ->> 'variantId',
      'description', v_neg ->> 'description', 'quantityAfter', (v_neg ->> 'quantityAfter')::numeric);
  end loop;

  insert into public.offline_sales
    (sale_id, business_id, branch_id, device_id, local_ref, snapshot_id, sold_at, conflicts, status)
    values (v_sale_id, p_business_id, p_branch_id, p_device_id, p_local_ref, p_snapshot_id,
            p_sold_at, v_conflicts,
            case when jsonb_array_length(v_conflicts) = 0 then 'synced' else 'needs_review' end);

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'sale.synced_offline', 'sale', v_sale_id::text,
            jsonb_build_object('device_id', p_device_id, 'local_ref', p_local_ref,
                               'sold_at', p_sold_at, 'conflicts', jsonb_array_length(v_conflicts)));

  return v_result || jsonb_build_object(
    'status', case when jsonb_array_length(v_conflicts) = 0 then 'synced' else 'needs_review' end,
    'conflicts', v_conflicts,
    'soldAt', p_sold_at
  );
end;
$$;

revoke all on function public.create_offline_sale(uuid, uuid, uuid, text, uuid, timestamptz, text, text, jsonb, bigint)
  from public, anon, authenticated;
grant execute on function public.create_offline_sale(uuid, uuid, uuid, text, uuid, timestamptz, text, text, jsonb, bigint)
  to service_role;
