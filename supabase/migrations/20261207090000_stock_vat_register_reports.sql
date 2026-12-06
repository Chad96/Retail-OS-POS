-- Phase 8b: stock valuation, VAT report and register reconciliation.
--
-- Like the sales report, these are worked out here, in the database, from the immutable
-- records. The browser (and the backend) only show what these functions return. They use
-- the permissions added in 8a: reports.view for everything, reports.view_costs for cost.
--
-- Definitions:
--   * Stock valuation is a snapshot of NOW, not of a past date (stock levels are kept as
--     they are today, plus the movement history). It counts stock-tracked items only.
--     Stock at cost uses each variant's CURRENT cost price (excluding VAT). Retail value
--     uses the CURRENT selling price (VAT included). Negative stock (oversold) is counted
--     separately and is never valued, so it cannot hide real stock. Cost figures are null
--     for people without reports.view_costs.
--   * The VAT report shows output VAT by tax category and rate, from the rate and VAT
--     recorded on each sale line at the time, less the same on refunds (a refund counts on
--     the day it was made). It is a WORKING SUMMARY to help prepare a return, not a VAT201.
--     It has no input VAT, because purchase costs are recorded excluding VAT.
--   * Register reconciliation lists the shifts opened in a period (days in the business's
--     time zone) with what was expected, what was counted and the difference, and whether
--     a flagged close has been reviewed.
--   * Only branches the caller may use are included; asking for another branch is refused.

-- ---------------------------------------------------------------------------
-- Helper: the branches a person may report on
-- ---------------------------------------------------------------------------
create function private.report_branches(p_actor uuid, p_business_id uuid, p_branch_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branches uuid[];
begin
  if p_branch_id is not null then
    if not exists (select 1 from public.branches
                   where id = p_branch_id and business_id = p_business_id) then
      raise exception 'Branch not found' using errcode = 'RO002';
    end if;
    if not private.user_has_branch_access(p_actor, p_business_id, p_branch_id) then
      raise exception 'You do not have access to this branch' using errcode = 'RO001';
    end if;
    return array[p_branch_id];
  end if;
  select coalesce(array_agg(b.id), '{}') into v_branches
    from public.branches b
    where b.business_id = p_business_id
      and private.user_has_branch_access(p_actor, p_business_id, b.id);
  return v_branches;
end;
$$;
revoke all on function private.report_branches(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- stock_valuation_report
-- ---------------------------------------------------------------------------
create function public.stock_valuation_report(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_costs boolean;
  v_branches uuid[];
  v_result jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'reports.view') then
    raise exception 'You do not have permission to view reports' using errcode = 'RO001';
  end if;
  v_costs := private.user_has_permission(p_actor, p_business_id, 'reports.view_costs');
  v_branches := private.report_branches(p_actor, p_business_id, p_branch_id);

  with
  stock as (
    select sl.branch_id, sl.variant_id, sl.quantity,
           greatest(sl.quantity, 0) as counted_qty,
           p.name || case when v.name <> '' then ' - ' || v.name else '' end as description,
           v.sku, c.id as category_id, coalesce(c.name, 'Uncategorised') as category,
           coalesce(vc.cost_price_cents, 0) as unit_cost,
           (vc.variant_id is null or vc.cost_price_cents = 0) as no_cost,
           v.selling_price_cents as unit_price
    from public.stock_levels sl
    join public.product_variants v on v.id = sl.variant_id and v.business_id = sl.business_id
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    left join public.categories c on c.id = p.category_id and c.business_id = p.business_id
    left join public.variant_costs vc on vc.variant_id = v.id and vc.business_id = v.business_id
    where sl.business_id = p_business_id
      and sl.branch_id = any (v_branches)
      and p.track_stock
  ),
  priced as (
    select s.*,
           round(s.counted_qty * s.unit_cost)::bigint as cost_value,
           round(s.counted_qty * s.unit_price)::bigint as retail_value
    from stock s
  ),
  totals as (
    select coalesce(sum(counted_qty), 0) as units,
           count(*) filter (where counted_qty > 0) as lines_in_stock,
           coalesce(sum(cost_value), 0) as cost_value,
           coalesce(sum(retail_value), 0) as retail_value,
           count(*) filter (where quantity < 0) as negative_lines,
           coalesce(sum(-quantity) filter (where quantity < 0), 0) as negative_units,
           count(*) filter (where counted_qty > 0 and no_cost) as no_cost_lines
    from priced
  ),
  by_branch as (
    select b.id as branch_id, b.name,
           coalesce(sum(p.counted_qty), 0) as units,
           coalesce(sum(p.cost_value), 0) as cost_value,
           coalesce(sum(p.retail_value), 0) as retail_value
    from public.branches b
    left join priced p on p.branch_id = b.id
    where b.business_id = p_business_id and b.id = any (v_branches)
    group by b.id, b.name
  ),
  by_category as (
    select p.category_id, p.category as name,
           sum(p.counted_qty) as units,
           sum(p.cost_value) as cost_value,
           sum(p.retail_value) as retail_value
    from priced p
    group by p.category_id, p.category
    having sum(p.counted_qty) > 0
  ),
  lines as (
    select p.variant_id, max(p.description) as description, max(p.sku) as sku,
           max(p.category) as category,
           sum(p.counted_qty) as units, sum(p.cost_value) as cost_value,
           sum(p.retail_value) as retail_value,
           bool_or(p.no_cost) as no_cost
    from priced p
    group by p.variant_id
    having sum(p.counted_qty) > 0
  )
  select jsonb_build_object(
    'asOf', now(),
    'branchId', p_branch_id,
    'canSeeCosts', v_costs,
    'totals', (select jsonb_build_object(
        'units', t.units,
        'linesInStock', t.lines_in_stock,
        'costValueCents', case when v_costs then t.cost_value end,
        'retailValueCents', t.retail_value,
        'negativeLines', t.negative_lines,
        'negativeUnits', t.negative_units,
        'noCostLines', case when v_costs then t.no_cost_lines end
      ) from totals t),
    'byBranch', coalesce((select jsonb_agg(jsonb_build_object(
        'branchId', b.branch_id, 'name', b.name, 'units', b.units,
        'costValueCents', case when v_costs then b.cost_value end,
        'retailValueCents', b.retail_value
      ) order by b.name) from by_branch b), '[]'::jsonb),
    'byCategory', coalesce((select jsonb_agg(jsonb_build_object(
        'categoryId', c.category_id, 'name', c.name, 'units', c.units,
        'costValueCents', case when v_costs then c.cost_value end,
        'retailValueCents', c.retail_value
      ) order by (case when v_costs then c.cost_value else c.retail_value end) desc, c.name)
      from by_category c), '[]'::jsonb),
    'topLines', coalesce((select jsonb_agg(x.j order by x.ord) from (
        select jsonb_build_object(
                 'variantId', l.variant_id, 'description', l.description, 'sku', l.sku,
                 'category', l.category, 'units', l.units,
                 'costValueCents', case when v_costs then l.cost_value end,
                 'retailValueCents', l.retail_value,
                 'noCost', case when v_costs then l.no_cost end
               ) as j,
               row_number() over (order by (case when v_costs then l.cost_value else l.retail_value end) desc,
                                  l.description) as ord
        from lines l
        order by ord limit 20) x), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.stock_valuation_report(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.stock_valuation_report(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- vat_report
-- ---------------------------------------------------------------------------
create function public.vat_report(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_from date,
  p_to date
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_branches uuid[];
  v_start timestamptz;
  v_end timestamptz;
  v_result jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'reports.view') then
    raise exception 'You do not have permission to view reports' using errcode = 'RO001';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Choose a start date that is not after the end date' using errcode = 'RO004';
  end if;
  if p_to - p_from > 365 then
    raise exception 'A report can cover at most 366 days' using errcode = 'RO004';
  end if;

  select timezone into v_tz from public.businesses where id = p_business_id;
  if v_tz is null then
    raise exception 'Business not found' using errcode = 'RO002';
  end if;
  v_branches := private.report_branches(p_actor, p_business_id, p_branch_id);
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;

  with
  lines as (
    select si.tax_category_name as category, si.tax_treatment as treatment,
           si.vat_rate_bps as rate_bps,
           si.total_cents as sales_incl, si.vat_cents as sales_vat,
           0::bigint as refunds_incl, 0::bigint as refunds_vat
    from public.sales s
    join public.sale_items si on si.sale_id = s.id and si.business_id = s.business_id
    where s.business_id = p_business_id
      and s.created_at >= v_start and s.created_at < v_end
      and s.branch_id = any (v_branches)
    union all
    select si.tax_category_name, si.tax_treatment, si.vat_rate_bps,
           0, 0, ri.total_cents, ri.vat_cents
    from public.refunds r
    join public.refund_items ri on ri.refund_id = r.id and ri.business_id = r.business_id
    join public.sale_items si on si.id = ri.sale_item_id
    where r.business_id = p_business_id
      and r.created_at >= v_start and r.created_at < v_end
      and r.branch_id = any (v_branches)
  ),
  by_rate as (
    select l.category, l.treatment, l.rate_bps,
           sum(l.sales_incl) as sales_incl, sum(l.sales_vat) as sales_vat,
           sum(l.refunds_incl) as refunds_incl, sum(l.refunds_vat) as refunds_vat
    from lines l
    group by l.category, l.treatment, l.rate_bps
  ),
  totals as (
    select coalesce(sum(sales_incl), 0) as sales_incl, coalesce(sum(sales_vat), 0) as sales_vat,
           coalesce(sum(refunds_incl), 0) as refunds_incl, coalesce(sum(refunds_vat), 0) as refunds_vat
    from by_rate
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'timezone', v_tz,
                                 'branchId', p_branch_id),
    'totals', (select jsonb_build_object(
        'salesInclCents', t.sales_incl,
        'salesVatCents', t.sales_vat,
        'refundsInclCents', t.refunds_incl,
        'refundsVatCents', t.refunds_vat,
        'netInclCents', t.sales_incl - t.refunds_incl,
        'netVatCents', t.sales_vat - t.refunds_vat,
        'netExclCents', (t.sales_incl - t.refunds_incl) - (t.sales_vat - t.refunds_vat)
      ) from totals t),
    'byRate', coalesce((select jsonb_agg(jsonb_build_object(
        'category', r.category, 'treatment', r.treatment, 'rateBps', r.rate_bps,
        'salesInclCents', r.sales_incl, 'salesVatCents', r.sales_vat,
        'refundsInclCents', r.refunds_incl, 'refundsVatCents', r.refunds_vat,
        'netInclCents', r.sales_incl - r.refunds_incl,
        'netVatCents', r.sales_vat - r.refunds_vat,
        'netExclCents', (r.sales_incl - r.refunds_incl) - (r.sales_vat - r.refunds_vat)
      ) order by r.rate_bps desc, r.treatment, r.category) from by_rate r), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.vat_report(uuid, uuid, uuid, date, date) from public, anon, authenticated;
grant execute on function public.vat_report(uuid, uuid, uuid, date, date) to service_role;

-- ---------------------------------------------------------------------------
-- register_reconciliation
-- ---------------------------------------------------------------------------
create function public.register_reconciliation(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_from date,
  p_to date
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_branches uuid[];
  v_start timestamptz;
  v_end timestamptz;
  v_rows jsonb;
  v_result jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'reports.view') then
    raise exception 'You do not have permission to view reports' using errcode = 'RO001';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Choose a start date that is not after the end date' using errcode = 'RO004';
  end if;
  if p_to - p_from > 365 then
    raise exception 'A report can cover at most 366 days' using errcode = 'RO004';
  end if;

  select timezone into v_tz from public.businesses where id = p_business_id;
  if v_tz is null then
    raise exception 'Business not found' using errcode = 'RO002';
  end if;
  v_branches := private.report_branches(p_actor, p_business_id, p_branch_id);
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;

  -- One row per shift opened in the period. The cash breakdown comes from the same
  -- function the till uses, so the two can never disagree.
  select coalesce(jsonb_agg(x.j order by x.opened_at desc, x.shift_id), '[]'::jsonb) into v_rows
  from (
    select sh.id as shift_id, sh.opened_at,
           jsonb_build_object(
             'shiftId', sh.id,
             'registerId', sh.register_id,
             'registerName', rg.name,
             'branchId', sh.branch_id,
             'branchName', b.name,
             'openedBy', coalesce(po.full_name, ''),
             'openedAt', sh.opened_at,
             'closedBy', coalesce(pc.full_name, ''),
             'closedAt', sh.closed_at,
             'status', sh.status,
             'openingFloatCents', sh.opening_float_cents,
             'cashSalesCents', (t.v ->> 'cashSalesCents')::bigint,
             'cardSalesCents', (t.v ->> 'cardSalesCents')::bigint,
             'cashRefundsCents', (t.v ->> 'cashRefundsCents')::bigint,
             'cardRefundsCents', (t.v ->> 'cardRefundsCents')::bigint,
             'cashInCents', (t.v ->> 'cashInCents')::bigint,
             'cashOutCents', (t.v ->> 'cashOutCents')::bigint,
             'expectedCents', coalesce(sh.expected_cents, (t.v ->> 'expectedCashCents')::bigint),
             'countedCents', sh.counted_cents,
             'varianceCents', sh.variance_cents,
             'varianceReason', sh.variance_reason,
             'reviewRequired', sh.review_required,
             'reviewed', sh.reviewed_at is not null,
             'reviewedBy', coalesce(pr.full_name, '')
           ) as j
    from public.shifts sh
    join public.registers rg on rg.id = sh.register_id and rg.business_id = sh.business_id
    join public.branches b on b.id = sh.branch_id and b.business_id = sh.business_id
    left join public.profiles po on po.id = sh.opened_by
    left join public.profiles pc on pc.id = sh.closed_by
    left join public.profiles pr on pr.id = sh.reviewed_by
    cross join lateral (select public.shift_totals(sh.business_id, sh.id) as v) t
    where sh.business_id = p_business_id
      and sh.opened_at >= v_start and sh.opened_at < v_end
      and sh.branch_id = any (v_branches)
    order by sh.opened_at desc, sh.id
    limit 500
  ) x;

  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'timezone', v_tz,
                                 'branchId', p_branch_id),
    'totals', jsonb_build_object(
      'shifts', count(*),
      'openShifts', count(*) filter (where sh.status = 'open'),
      'closedShifts', count(*) filter (where sh.status = 'closed'),
      'balancedShifts', count(*) filter (where sh.status = 'closed' and sh.variance_cents = 0),
      'overCents', coalesce(sum(sh.variance_cents) filter (where sh.variance_cents > 0), 0),
      'shortCents', coalesce(-sum(sh.variance_cents) filter (where sh.variance_cents < 0), 0),
      'netVarianceCents', coalesce(sum(sh.variance_cents), 0),
      'flaggedShifts', count(*) filter (where sh.review_required),
      'awaitingReview', count(*) filter (where sh.review_required and sh.reviewed_at is null)
    ),
    'shifts', v_rows,
    'truncated', count(*) > 500
  ) into v_result
  from public.shifts sh
  where sh.business_id = p_business_id
    and sh.opened_at >= v_start and sh.opened_at < v_end
    and sh.branch_id = any (v_branches);
  return v_result;
end;
$$;

revoke all on function public.register_reconciliation(uuid, uuid, uuid, date, date)
  from public, anon, authenticated;
grant execute on function public.register_reconciliation(uuid, uuid, uuid, date, date)
  to service_role;
