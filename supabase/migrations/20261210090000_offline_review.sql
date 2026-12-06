-- Phase 9c: reviewing offline sales that the server flagged.
--
-- When an offline sale reaches the server, anything that differs from today (a price or VAT
-- rate that changed, an item no longer for sale, stock sold beyond what was counted) is
-- recorded on the sale and the sale is flagged (see 9b). This slice is the manager's side:
-- a list of what is flagged and a way to mark each one reviewed, with a note.
--
--   * Reviewing never changes the sale, its price, its stock or its invoice. The sale stands
--     as it was recorded (the customer paid what they were shown); review is the record that
--     a person looked at the difference. Wrong prices, VAT or stock are put right through the
--     normal tools: a price edit, a refund, a stock adjustment or a stocktake.
--   * Only owners and managers (offline.review) may review, only at branches they may use.
--   * A sale is reviewed once. A manager may review a sale they made themselves (a sole
--     owner has no one else), as with a register review, but it is recorded as such.
--   * Reviews are audited.

insert into public.permissions (key, description) values
  ('offline.review', 'See flagged offline sales and mark them reviewed');
select private.grant_permission_to_system_roles('offline.review', array['owner', 'manager']);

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
      'reports.view', 'reports.view_costs',
      'offline.review'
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
-- list_offline_sales: what to review
-- ---------------------------------------------------------------------------
create function public.list_offline_sales(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_status text,
  p_limit integer,
  p_offset integer
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branches uuid[];
  v_items jsonb;
  v_total integer;
  v_waiting integer;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'offline.review') then
    raise exception 'You do not have permission to review offline sales' using errcode = 'RO001';
  end if;
  if p_status not in ('needs_review', 'reviewed', 'all') then
    raise exception 'Choose needs_review, reviewed or all' using errcode = 'RO004';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 or p_offset is null or p_offset < 0 then
    raise exception 'The page is not valid' using errcode = 'RO004';
  end if;
  v_branches := private.report_branches(p_actor, p_business_id, p_branch_id);

  select count(*) filter (where p_status = 'all' or os.status = p_status),
         count(*) filter (where os.status = 'needs_review')
    into v_total, v_waiting
    from public.offline_sales os
    where os.business_id = p_business_id and os.branch_id = any (v_branches);

  select coalesce(jsonb_agg(x.j order by x.synced_at desc, x.sale_id), '[]'::jsonb) into v_items
  from (
    select os.sale_id, os.synced_at,
           jsonb_build_object(
             'saleId', os.sale_id,
             'invoiceNumber', s.invoice_number,
             'branchId', os.branch_id,
             'branchName', b.name,
             'cashierName', coalesce(pc.full_name, ''),
             'totalCents', s.total_cents,
             'soldAt', os.sold_at,
             'syncedAt', os.synced_at,
             'deviceId', os.device_id,
             'localRef', os.local_ref,
             'status', os.status,
             'conflicts', os.conflicts,
             'reviewedByName', coalesce(pr.full_name, ''),
             'reviewedAt', os.reviewed_at,
             'reviewNote', os.review_note
           ) as j
    from public.offline_sales os
    join public.sales s on s.id = os.sale_id and s.business_id = os.business_id
    join public.branches b on b.id = os.branch_id and b.business_id = os.business_id
    left join public.profiles pc on pc.id = s.cashier_user_id
    left join public.profiles pr on pr.id = os.reviewed_by
    where os.business_id = p_business_id
      and os.branch_id = any (v_branches)
      and (p_status = 'all' or os.status = p_status)
    order by os.synced_at desc, os.sale_id
    limit p_limit offset p_offset
  ) x;

  return jsonb_build_object('items', v_items, 'total', v_total, 'awaitingReview', v_waiting);
end;
$$;

revoke all on function public.list_offline_sales(uuid, uuid, uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.list_offline_sales(uuid, uuid, uuid, text, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- review_offline_sale: a person has looked at what differed
-- ---------------------------------------------------------------------------
create function public.review_offline_sale(
  p_actor uuid,
  p_business_id uuid,
  p_sale_id uuid,
  p_note text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_os public.offline_sales;
  v_cashier uuid;
  v_note text;
  v_own boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'offline.review') then
    raise exception 'Only a manager can review an offline sale' using errcode = 'RO001';
  end if;
  select * into v_os from public.offline_sales
    where sale_id = p_sale_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Offline sale not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_os.branch_id, true);
  if v_os.status = 'reviewed' then
    raise exception 'This sale was already reviewed' using errcode = 'RO003';
  end if;
  if v_os.status <> 'needs_review' then
    raise exception 'This sale has nothing to review' using errcode = 'RO003';
  end if;
  v_note := nullif(btrim(p_note), '');
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'The note is too long (500 characters at most)' using errcode = 'RO004';
  end if;

  select cashier_user_id into v_cashier from public.sales
    where id = p_sale_id and business_id = p_business_id;
  v_own := p_actor = v_cashier;

  update public.offline_sales
    set status = 'reviewed', reviewed_by = p_actor, reviewed_at = now(), review_note = v_note
    where sale_id = p_sale_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'offline_sale.reviewed', 'sale', p_sale_id::text,
            jsonb_build_object('branch_id', v_os.branch_id, 'conflicts', jsonb_array_length(v_os.conflicts),
                               'own_sale', v_own));

  return jsonb_build_object('saleId', p_sale_id, 'status', 'reviewed', 'ownSale', v_own);
end;
$$;

revoke all on function public.review_offline_sale(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.review_offline_sale(uuid, uuid, uuid, text) to service_role;
