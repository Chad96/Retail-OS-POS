-- Phase 8a: sales reports.
--
-- Reports are worked out here, in the database, from the immutable sale, refund and
-- cost rows. The browser (and the backend) only ever show what this function returns.
--
-- Definitions:
--   * A day is a calendar day in the BUSINESS's own time zone.
--   * Net sales = sales minus refunds. A refund counts on the day it was made, not the
--     day of the sale it reverses.
--   * Net sales excluding VAT = net sales - VAT, where VAT is the VAT on sales less the
--     VAT on refunds.
--   * COGS (cost of goods sold) uses the cost recorded on each sale line AT THE TIME OF
--     SALE (excluding VAT), so profit never shifts when a cost price changes later. A
--     refunded line that went back into stock reverses its cost; refunded damaged goods
--     keep the cost as a loss.
--   * Gross profit = net sales excluding VAT - COGS. Cost and profit figures are only
--     returned to people with reports.view_costs; everyone else gets null.
--   * Cash rounding (to 5c) is its own line and is never mixed into sales or VAT.
--   * Only branches the caller may use are included; asking for a branch they cannot use
--     is refused. A report covers at most 366 days.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('reports.view', 'View sales reports (sales, refunds, VAT, payment methods)'),
  ('reports.view_costs', 'See cost of goods and profit in reports');

select private.grant_permission_to_system_roles('reports.view', array['owner', 'manager']);
select private.grant_permission_to_system_roles('reports.view_costs', array['owner', 'manager']);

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
      'loyalty.view', 'loyalty.manage',
      'reports.view', 'reports.view_costs'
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
-- sales_report
-- ---------------------------------------------------------------------------
create function public.sales_report(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_from date,
  p_to date,
  p_group text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_costs boolean;
  v_branches uuid[];
  v_start timestamptz;
  v_end timestamptz;
  v_step interval;
  v_first date;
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
  if p_group not in ('day', 'week', 'month') then
    raise exception 'Group by day, week or month' using errcode = 'RO004';
  end if;
  v_costs := private.user_has_permission(p_actor, p_business_id, 'reports.view_costs');

  select timezone into v_tz from public.businesses where id = p_business_id;
  if v_tz is null then
    raise exception 'Business not found' using errcode = 'RO002';
  end if;

  -- Only branches this person may use.
  if p_branch_id is not null then
    if not exists (select 1 from public.branches
                   where id = p_branch_id and business_id = p_business_id) then
      raise exception 'Branch not found' using errcode = 'RO002';
    end if;
    if not private.user_has_branch_access(p_actor, p_business_id, p_branch_id) then
      raise exception 'You do not have access to this branch' using errcode = 'RO001';
    end if;
    v_branches := array[p_branch_id];
  else
    select coalesce(array_agg(b.id), '{}') into v_branches
      from public.branches b
      where b.business_id = p_business_id
        and private.user_has_branch_access(p_actor, p_business_id, b.id);
  end if;

  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;
  v_step := case p_group when 'day' then interval '1 day'
                         when 'week' then interval '7 days'
                         else interval '1 month' end;
  v_first := case p_group when 'day' then p_from
                          when 'week' then date_trunc('week', p_from)::date
                          else date_trunc('month', p_from)::date end;

  with
  -- One row per sold or refunded line. Refunds are negative, on the day they were made.
  lines as (
    select (s.created_at at time zone v_tz)::date as day,
           s.id as doc_id, s.branch_id, si.variant_id, si.description, si.sku,
           s.cashier_user_id as person,
           si.quantity as qty, si.total_cents as incl, si.vat_cents as vat,
           round(si.quantity * coalesce(sic.unit_cost_cents, 0))::bigint as cost,
           (coalesce(sic.unit_cost_cents, 0) = 0) as no_cost
    from public.sales s
    join public.sale_items si on si.sale_id = s.id and si.business_id = s.business_id
    left join public.sale_item_costs sic on sic.sale_item_id = si.id
    where s.business_id = p_business_id
      and s.created_at >= v_start and s.created_at < v_end
      and s.branch_id = any (v_branches)
    union all
    select (r.created_at at time zone v_tz)::date,
           r.id, r.branch_id, si.variant_id, si.description, si.sku,
           r.processed_by,
           -ri.quantity, -ri.total_cents, -ri.vat_cents,
           case when ri.restocked
                then -round(ri.quantity * coalesce(sic.unit_cost_cents, 0))::bigint else 0 end,
           false
    from public.refunds r
    join public.refund_items ri on ri.refund_id = r.id and ri.business_id = r.business_id
    join public.sale_items si on si.id = ri.sale_item_id
    left join public.sale_item_costs sic on sic.sale_item_id = si.id
    where r.business_id = p_business_id
      and r.created_at >= v_start and r.created_at < v_end
      and r.branch_id = any (v_branches)
  ),
  sale_rows as (
    select s.id, s.branch_id, s.cashier_user_id, s.total_cents, s.discount_cents, s.rounding_cents,
           (s.created_at at time zone v_tz)::date as day
    from public.sales s
    where s.business_id = p_business_id
      and s.created_at >= v_start and s.created_at < v_end
      and s.branch_id = any (v_branches)
  ),
  refund_rows as (
    select r.id, r.branch_id, r.processed_by, r.total_cents,
           (r.created_at at time zone v_tz)::date as day
    from public.refunds r
    where r.business_id = p_business_id
      and r.created_at >= v_start and r.created_at < v_end
      and r.branch_id = any (v_branches)
  ),
  buckets as (
    select (v_first + (n * v_step))::date as bucket
    from generate_series(0, 400) as n
    where (v_first + (n * v_step))::date <= p_to
  ),
  bucket_of as (
    select day, (case p_group when 'day' then day
                              when 'week' then date_trunc('week', day)::date
                              else date_trunc('month', day)::date end) as bucket
    from (select day from lines union select day from sale_rows union select day from refund_rows) d
  ),
  series as (
    select b.bucket,
           coalesce((select count(*) from sale_rows sr join bucket_of bo on bo.day = sr.day
                     where bo.bucket = b.bucket), 0) as sales_count,
           coalesce((select sum(l.incl) from lines l join bucket_of bo on bo.day = l.day
                     where bo.bucket = b.bucket), 0) as net,
           coalesce((select sum(l.incl - l.vat) from lines l join bucket_of bo on bo.day = l.day
                     where bo.bucket = b.bucket), 0) as net_ex,
           coalesce((select sum(l.cost) from lines l join bucket_of bo on bo.day = l.day
                     where bo.bucket = b.bucket), 0) as cogs
    from buckets b
  ),
  products as (
    select l.variant_id,
           max(l.description) as description, max(l.sku) as sku,
           sum(l.qty) as units, sum(l.incl) as net, sum(l.incl - l.vat) as net_ex, sum(l.cost) as cogs
    from lines l group by l.variant_id
  ),
  catalogue as (
    select v.id as variant_id,
           p.name || case when v.name <> '' then ' - ' || v.name else '' end as description,
           v.sku, c.id as category_id, coalesce(c.name, 'Uncategorised') as category
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    left join public.categories c on c.id = p.category_id and c.business_id = p.business_id
    where v.business_id = p_business_id
  ),
  product_view as (
    select cat.variant_id, cat.description, cat.sku, cat.category,
           coalesce(pr.units, 0) as units, coalesce(pr.net, 0) as net,
           coalesce(pr.net_ex, 0) as net_ex, coalesce(pr.cogs, 0) as cogs
    from catalogue cat
    join public.product_variants v on v.id = cat.variant_id
    join public.products p on p.id = v.product_id
    left join products pr on pr.variant_id = cat.variant_id
    where v.is_active and p.is_active
  ),
  by_category as (
    select cat.category_id, cat.category as name,
           sum(l.qty) as units, sum(l.incl) as net, sum(l.incl - l.vat) as net_ex, sum(l.cost) as cogs
    from lines l join catalogue cat on cat.variant_id = l.variant_id
    group by cat.category_id, cat.category
  ),
  by_person as (
    select l.person as user_id, sum(l.incl) as net,
           (select count(*) from sale_rows sr where sr.cashier_user_id = l.person) as sales_count
    from lines l group by l.person
  ),
  by_branch as (
    select b.id as branch_id, b.name,
           coalesce((select sum(l.incl) from lines l where l.branch_id = b.id), 0) as net,
           coalesce((select sum(l.incl - l.vat) from lines l where l.branch_id = b.id), 0) as net_ex,
           coalesce((select sum(l.cost) from lines l where l.branch_id = b.id), 0) as cogs,
           (select count(*) from sale_rows sr where sr.branch_id = b.id) as sales_count
    from public.branches b
    where b.business_id = p_business_id and b.id = any (v_branches)
  ),
  payments as (
    select m.method,
           coalesce((select sum(sp.amount_cents) from public.sale_payments sp
                     join sale_rows sr on sr.id = sp.sale_id
                     where sp.business_id = p_business_id and sp.method = m.method), 0) as received,
           coalesce((select sum(rp.amount_cents) from public.refund_payments rp
                     join refund_rows rr on rr.id = rp.refund_id
                     where rp.business_id = p_business_id and rp.method = m.method), 0) as refunded
    from (values ('cash'), ('card')) as m (method)
  ),
  totals as (
    select
      (select count(*) from sale_rows) as sales_count,
      (select count(*) from refund_rows) as refund_count,
      coalesce((select sum(total_cents) from sale_rows), 0) as gross_sales,
      coalesce((select sum(total_cents) from refund_rows), 0) as refunds,
      coalesce((select sum(incl) from lines), 0) as net,
      coalesce((select sum(vat) from lines), 0) as vat,
      coalesce((select sum(qty) from lines), 0) as units,
      coalesce((select sum(discount_cents) from sale_rows), 0) as discounts,
      coalesce((select sum(rounding_cents) from sale_rows), 0) as rounding,
      coalesce((select sum(cost) from lines), 0) as cogs,
      (select count(*) from lines where no_cost) as zero_cost_lines
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'group', p_group,
                                 'timezone', v_tz, 'branchId', p_branch_id),
    'canSeeCosts', v_costs,
    'totals', (select jsonb_build_object(
        'salesCount', t.sales_count,
        'refundCount', t.refund_count,
        'grossSalesCents', t.gross_sales,
        'refundsCents', t.refunds,
        'netSalesCents', t.net,
        'vatCents', t.vat,
        'netExVatCents', t.net - t.vat,
        'unitsSold', t.units,
        'discountsCents', t.discounts,
        'cashRoundingCents', t.rounding,
        'averageSaleCents', case when t.sales_count > 0 then round(t.gross_sales::numeric / t.sales_count) else 0 end,
        'cogsCents', case when v_costs then t.cogs end,
        'grossProfitCents', case when v_costs then t.net - t.vat - t.cogs end,
        'marginBps', case when v_costs and t.net - t.vat > 0
                          then round((t.net - t.vat - t.cogs)::numeric * 10000 / (t.net - t.vat)) end,
        'zeroCostLines', case when v_costs then t.zero_cost_lines end
      ) from totals t),
    'series', coalesce((select jsonb_agg(jsonb_build_object(
        'start', s.bucket, 'salesCount', s.sales_count, 'netSalesCents', s.net,
        'netExVatCents', s.net_ex,
        'grossProfitCents', case when v_costs then s.net_ex - s.cogs end
      ) order by s.bucket) from series s), '[]'::jsonb),
    'byPayment', coalesce((select jsonb_agg(jsonb_build_object(
        'method', p.method, 'receivedCents', p.received, 'refundedCents', p.refunded,
        'netCents', p.received - p.refunded) order by p.method) from payments p), '[]'::jsonb),
    'byCategory', coalesce((select jsonb_agg(jsonb_build_object(
        'categoryId', c.category_id, 'name', c.name, 'units', c.units, 'netSalesCents', c.net,
        'netExVatCents', c.net_ex,
        'grossProfitCents', case when v_costs then c.net_ex - c.cogs end
      ) order by c.net desc, c.name) from by_category c), '[]'::jsonb),
    'byEmployee', coalesce((select jsonb_agg(jsonb_build_object(
        'userId', e.user_id, 'name', coalesce(pf.full_name, ''), 'salesCount', e.sales_count,
        'netSalesCents', e.net) order by e.net desc, pf.full_name)
        from by_person e left join public.profiles pf on pf.id = e.user_id), '[]'::jsonb),
    'byBranch', coalesce((select jsonb_agg(jsonb_build_object(
        'branchId', b.branch_id, 'name', b.name, 'salesCount', b.sales_count,
        'netSalesCents', b.net, 'netExVatCents', b.net_ex,
        'grossProfitCents', case when v_costs then b.net_ex - b.cogs end
      ) order by b.net desc, b.name) from by_branch b), '[]'::jsonb),
    'bestProducts', coalesce((select jsonb_agg(x.j order by x.ord) from (
        select jsonb_build_object(
          'variantId', pv.variant_id, 'description', pv.description, 'sku', pv.sku,
          'category', pv.category, 'units', pv.units, 'netSalesCents', pv.net,
          'netExVatCents', pv.net_ex,
          'grossProfitCents', case when v_costs then pv.net_ex - pv.cogs end) as j,
          row_number() over (order by pv.units desc, pv.net desc, pv.description) as ord
        from product_view pv where pv.units > 0
        order by pv.units desc, pv.net desc, pv.description limit 20) x), '[]'::jsonb),
    'slowProducts', coalesce((select jsonb_agg(x.j order by x.ord) from (
        select jsonb_build_object(
          'variantId', pv.variant_id, 'description', pv.description, 'sku', pv.sku,
          'category', pv.category, 'units', pv.units, 'netSalesCents', pv.net,
          'netExVatCents', pv.net_ex,
          'grossProfitCents', case when v_costs then pv.net_ex - pv.cogs end) as j,
          row_number() over (order by pv.units asc, pv.description) as ord
        from product_view pv
        order by pv.units asc, pv.description limit 20) x), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.sales_report(uuid, uuid, uuid, date, date, text)
  from public, anon, authenticated;
grant execute on function public.sales_report(uuid, uuid, uuid, date, date, text) to service_role;
