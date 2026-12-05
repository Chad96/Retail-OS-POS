-- Phase 6a: suppliers and purchase orders (no stock effect yet).
--
-- A purchase order (PO) is what the business intends to buy from a supplier:
-- which products, how many, at what agreed cost. Receiving the goods and the
-- stock it moves arrive in slice 6b. Nothing here touches stock.
--
-- Rules this migration enforces:
--   * Costs on a PO are in cents and EXCLUDE VAT (the retailer reclaims input
--     VAT, so profit is measured ex-VAT). Line totals are worked out by the
--     database (round half up of unit cost x quantity), never sent by the browser.
--   * A PO is editable only while it is a DRAFT. Once submitted its supplier,
--     branch, lines and total are fixed by triggers; the only ways forward are
--     approve, decline (back to draft, with a reason) or cancel.
--   * PO numbers (PO-000001, ...) are sequential and gap-free per business and are
--     taken when the order is SUBMITTED, so drafts and abandoned drafts use none.
--   * Approval is optional: a PO whose total is above the business's threshold
--     (default R5 000 excl. VAT) waits for a manager; below it, submitting
--     approves it. Someone approving their own PO is allowed (a sole owner has no
--     one else) but recorded as such.
--   * Purchase orders are never deleted. A mistake is cancelled, with a reason.
--   * Costs are sensitive: purchases.view implies seeing them, so by default only
--     owners and managers have it (cashiers have none of these permissions).

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('purchases.view', 'View suppliers and purchase orders, including costs'),
  ('purchases.manage', 'Add suppliers and raise, submit and cancel purchase orders'),
  ('purchases.approve', 'Approve or decline purchase orders waiting for approval');

select private.grant_permission_to_system_roles('purchases.view', array['owner', 'manager']);
select private.grant_permission_to_system_roles('purchases.manage', array['owner', 'manager']);
select private.grant_permission_to_system_roles('purchases.approve', array['owner', 'manager']);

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
      'registers.view', 'registers.manage', 'shifts.operate',
      'purchases.view', 'purchases.manage', 'purchases.approve'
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
-- PO numbers: the same per-business series table as invoices and credit notes
-- ---------------------------------------------------------------------------
alter table public.invoice_series
  add column po_prefix text not null default 'PO' check (po_prefix ~ '^[A-Z0-9-]{1,10}$'),
  add column next_po_number bigint not null default 1 check (next_po_number >= 1);

-- ---------------------------------------------------------------------------
-- Suppliers
-- ---------------------------------------------------------------------------
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  contact_name text check (contact_name is null or char_length(contact_name) <= 120),
  phone text check (phone is null or char_length(phone) <= 30),
  email text check (email is null or char_length(email) <= 254),
  vat_number text check (vat_number is null or char_length(vat_number) between 4 and 20),
  -- Free text such as "30 days from invoice".
  payment_terms text check (payment_terms is null or char_length(payment_terms) <= 100),
  notes text check (notes is null or char_length(notes) <= 1000),
  -- Archived suppliers keep their history but cannot be ordered from.
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);
create unique index suppliers_name_key on public.suppliers (business_id, lower(name));

-- ---------------------------------------------------------------------------
-- Purchasing settings: one row per business, created when first changed
-- ---------------------------------------------------------------------------
create table public.purchasing_settings (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  -- A PO whose total (excl. VAT) is above this needs approval. 0 = every PO does.
  approval_threshold_cents bigint not null default 500000
    check (approval_threshold_cents between 0 and 9999999999),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------
create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  -- Where the goods are to be delivered (and later received).
  branch_id uuid not null,
  supplier_id uuid not null,
  -- Null while a draft; taken at submission and never changed after.
  po_number text,
  po_seq bigint,
  status text not null default 'draft'
    check (status in ('draft', 'submitted', 'approved', 'cancelled')),
  expected_date date,
  supplier_reference text check (supplier_reference is null or char_length(supplier_reference) <= 60),
  note text check (note is null or char_length(note) <= 1000),
  -- Sum of the line totals, excl. VAT. Set by the database whenever lines are saved.
  total_cents bigint not null default 0 check (total_cents between 0 and 9999999999),
  -- Bumped on every save while a draft, so two people cannot overwrite each other.
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_by uuid,
  submitted_at timestamptz,
  -- True when the total was above the threshold at submission.
  approval_required boolean,
  approved_by uuid,
  approved_at timestamptz,
  -- True when the approver also submitted it (allowed, but recorded).
  approved_own boolean,
  declined_by uuid,
  declined_at timestamptz,
  decline_reason text check (decline_reason is null or char_length(decline_reason) <= 200),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 200),
  unique (id, business_id),
  foreign key (supplier_id, business_id) references public.suppliers (id, business_id),
  foreign key (branch_id, business_id) references public.branches (id, business_id),
  check ((po_number is null) = (po_seq is null))
);
create unique index purchase_orders_number_key on public.purchase_orders (business_id, po_number);
create unique index purchase_orders_seq_key on public.purchase_orders (business_id, po_seq);
create index purchase_orders_branch_idx on public.purchase_orders (business_id, branch_id, created_at desc);
create index purchase_orders_supplier_idx on public.purchase_orders (business_id, supplier_id, created_at desc);

create table public.purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  purchase_order_id uuid not null,
  line_no integer not null check (line_no >= 1),
  variant_id uuid not null,
  -- What it was called when ordered, so history survives later renames.
  description text not null,
  sku text not null,
  unit text not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  -- Agreed unit cost in cents, EXCLUDING VAT.
  unit_cost_cents bigint not null check (unit_cost_cents between 0 and 9999999999),
  line_total_cents bigint not null check (line_total_cents between 0 and 9999999999),
  unique (purchase_order_id, line_no),
  unique (purchase_order_id, variant_id),
  foreign key (purchase_order_id, business_id) references public.purchase_orders (id, business_id),
  foreign key (variant_id, business_id) references public.product_variants (id, business_id)
);
create index purchase_order_lines_order_idx on public.purchase_order_lines (purchase_order_id);
create index purchase_order_lines_variant_idx on public.purchase_order_lines (variant_id);

-- ---------------------------------------------------------------------------
-- Guards: what may change, and when
-- ---------------------------------------------------------------------------
-- A purchase order moves forward only along these paths, is never deleted, and
-- once submitted keeps its supplier, branch, dates and total.
create function private.guard_purchase_order() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Purchase orders are never deleted' using errcode = 'RO001';
  end if;

  if old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception 'A cancelled purchase order cannot be reopened' using errcode = 'RO001';
  end if;
  if old.status = 'approved' and new.status not in ('approved', 'cancelled') then
    raise exception 'An approved purchase order can only be cancelled' using errcode = 'RO001';
  end if;
  if old.status = 'submitted' and new.status not in ('submitted', 'approved', 'draft', 'cancelled') then
    raise exception 'That change is not allowed for a submitted purchase order' using errcode = 'RO001';
  end if;

  -- Once numbered, the number never changes.
  if old.po_number is not null and (new.po_number is distinct from old.po_number
      or new.po_seq is distinct from old.po_seq) then
    raise exception 'A purchase order number never changes' using errcode = 'RO001';
  end if;

  -- Past draft, the order itself is fixed (a decline returns it to draft first).
  if old.status <> 'draft' and (
       new.supplier_id is distinct from old.supplier_id
    or new.branch_id is distinct from old.branch_id
    or new.expected_date is distinct from old.expected_date
    or new.supplier_reference is distinct from old.supplier_reference
    or new.note is distinct from old.note
    or new.total_cents is distinct from old.total_cents
    or new.created_by is distinct from old.created_by
  ) then
    raise exception 'A submitted purchase order cannot be edited' using errcode = 'RO001';
  end if;
  return new;
end;
$$;
create trigger purchase_orders_guard before update or delete on public.purchase_orders
  for each row execute function private.guard_purchase_order();

-- Lines can change only while their order is a draft.
create function private.guard_purchase_order_line() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
begin
  select status into v_status from public.purchase_orders
    where id = coalesce(new.purchase_order_id, old.purchase_order_id);
  if v_status is distinct from 'draft' then
    raise exception 'The lines of a submitted purchase order cannot be changed' using errcode = 'RO001';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger purchase_order_lines_guard before insert or update or delete on public.purchase_order_lines
  for each row execute function private.guard_purchase_order_line();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.suppliers enable row level security;
alter table public.purchasing_settings enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_lines enable row level security;

create policy suppliers_select on public.suppliers
  for select to authenticated using (private.has_permission(business_id, 'purchases.view'));
create policy purchasing_settings_select on public.purchasing_settings
  for select to authenticated using (private.has_permission(business_id, 'purchases.view'));
create policy purchase_orders_select on public.purchase_orders
  for select to authenticated using (
    private.has_permission(business_id, 'purchases.view')
    and private.has_branch_access(business_id, branch_id)
  );
create policy purchase_order_lines_select on public.purchase_order_lines
  for select to authenticated using (
    exists (select 1 from public.purchase_orders o where o.id = purchase_order_id)
  );

grant select on public.suppliers, public.purchasing_settings, public.purchase_orders,
  public.purchase_order_lines to authenticated;
grant all on public.suppliers, public.purchasing_settings, public.purchase_orders,
  public.purchase_order_lines to service_role;
revoke delete, truncate on public.purchase_orders from service_role;

-- ---------------------------------------------------------------------------
-- save_purchase_order: create a draft, or replace a draft's details and lines
-- ---------------------------------------------------------------------------
-- p_lines: [{"variantId": "<uuid>", "quantity": 12, "unitCostCents": 4500}, ...]
create function public.save_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_version integer,
  p_supplier_id uuid,
  p_branch_id uuid,
  p_expected_date date,
  p_reference text,
  p_note text,
  p_lines jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_supplier public.suppliers;
  v_id uuid;
  v_line jsonb;
  v_n integer;
  v_i integer := 0;
  v_variant uuid;
  v_qty numeric;
  v_cost bigint;
  v_row record;
  v_line_total bigint;
  v_total bigint := 0;
  v_seen uuid[] := '{}';
  v_reference text;
  v_note text;
  v_version integer;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.manage') then
    raise exception 'You do not have permission to raise purchase orders' using errcode = 'RO001';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, p_branch_id, true);

  select * into v_supplier from public.suppliers
    where id = p_supplier_id and business_id = p_business_id;
  if not found then
    raise exception 'Supplier not found' using errcode = 'RO002';
  end if;
  if not v_supplier.is_active then
    raise exception '% is archived, so it cannot be ordered from', v_supplier.name using errcode = 'RO003';
  end if;

  v_reference := nullif(btrim(p_reference), '');
  v_note := nullif(btrim(p_note), '');
  if v_reference is not null and char_length(v_reference) > 60 then
    raise exception 'The reference is too long (60 characters at most)' using errcode = 'RO004';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'The note is too long (1000 characters at most)' using errcode = 'RO004';
  end if;
  if p_expected_date is not null and p_expected_date < current_date - 365 then
    raise exception 'The expected date is too far in the past' using errcode = 'RO004';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Add at least one item to the purchase order' using errcode = 'RO004';
  end if;
  v_n := jsonb_array_length(p_lines);
  if v_n < 1 or v_n > 100 then
    raise exception 'A purchase order needs between 1 and 100 lines' using errcode = 'RO004';
  end if;

  if p_po_id is null then
    insert into public.purchase_orders (
      business_id, branch_id, supplier_id, expected_date, supplier_reference, note, created_by
    ) values (
      p_business_id, p_branch_id, p_supplier_id, p_expected_date, v_reference, v_note, p_actor
    ) returning id, version into v_id, v_version;
  else
    select * into v_po from public.purchase_orders
      where id = p_po_id and business_id = p_business_id
      for update;
    if not found then
      raise exception 'Purchase order not found' using errcode = 'RO002';
    end if;
    perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
    if v_po.status <> 'draft' then
      raise exception 'Only a draft purchase order can be edited' using errcode = 'RO003';
    end if;
    if p_version is distinct from v_po.version then
      raise exception 'Someone else changed this purchase order. Reload it and try again.' using errcode = 'RO003';
    end if;
    v_id := p_po_id;
    delete from public.purchase_order_lines where purchase_order_id = v_id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_i := v_i + 1;
    begin
      v_variant := (v_line ->> 'variantId')::uuid;
    exception when invalid_text_representation then
      raise exception 'One of the items is not valid' using errcode = 'RO004';
    end;
    if v_variant = any (v_seen) then
      raise exception 'The same item is on the order twice. Change its quantity instead.' using errcode = 'RO004';
    end if;
    v_seen := v_seen || v_variant;

    if jsonb_typeof(v_line -> 'quantity') is distinct from 'number' then
      raise exception 'Enter a quantity for every item' using errcode = 'RO004';
    end if;
    v_qty := (v_line ->> 'quantity')::numeric;
    if v_qty <= 0 or v_qty > 999999 or v_qty <> round(v_qty, 3) then
      raise exception 'Quantities must be above zero, with at most 3 decimals' using errcode = 'RO004';
    end if;
    if jsonb_typeof(v_line -> 'unitCostCents') is distinct from 'number'
       or (v_line ->> 'unitCostCents')::numeric <> trunc((v_line ->> 'unitCostCents')::numeric)
       or (v_line ->> 'unitCostCents')::numeric < 0
       or (v_line ->> 'unitCostCents')::numeric > 9999999999 then
      raise exception 'Enter the unit cost for every item' using errcode = 'RO004';
    end if;
    v_cost := (v_line ->> 'unitCostCents')::bigint;

    select v.id, v.name as variant_name, v.sku, v.is_active,
           p.name as product_name, p.unit, p.is_active as product_active
      into v_row
      from public.product_variants v
      join public.products p on p.id = v.product_id and p.business_id = v.business_id
      where v.id = v_variant and v.business_id = p_business_id;
    if not found then
      raise exception 'One of the items could not be found' using errcode = 'RO002';
    end if;
    if not v_row.is_active or not v_row.product_active then
      raise exception '% is no longer for sale, so it cannot be ordered',
        btrim(v_row.product_name || ' ' || v_row.variant_name) using errcode = 'RO003';
    end if;
    -- Only items whose stock is counted can be bought for stock.
    perform private.assert_trackable_variant(p_business_id, v_variant);

    v_line_total := round(v_cost * v_qty)::bigint;
    v_total := v_total + v_line_total;
    if v_total > 9999999999 then
      raise exception 'The purchase order is too large' using errcode = 'RO004';
    end if;

    insert into public.purchase_order_lines (
      business_id, purchase_order_id, line_no, variant_id, description, sku, unit,
      quantity, unit_cost_cents, line_total_cents
    ) values (
      p_business_id, v_id, v_i, v_variant, btrim(v_row.product_name || ' ' || v_row.variant_name),
      v_row.sku, v_row.unit, v_qty, v_cost, v_line_total
    );
  end loop;

  if p_po_id is not null then
    update public.purchase_orders set
      branch_id = p_branch_id, supplier_id = p_supplier_id, expected_date = p_expected_date,
      supplier_reference = v_reference, note = v_note, total_cents = v_total,
      version = version + 1, updated_at = now()
    where id = v_id
    returning version into v_version;
  else
    update public.purchase_orders set total_cents = v_total where id = v_id;
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.saved', 'purchase_order', v_id::text,
            jsonb_build_object('created', p_po_id is null, 'supplier', v_supplier.name,
                               'branch_id', p_branch_id, 'lines', v_n, 'total_cents', v_total));

  return jsonb_build_object('purchaseOrderId', v_id, 'version', v_version, 'totalCents', v_total);
end;
$$;

revoke all on function public.save_purchase_order(uuid, uuid, uuid, integer, uuid, uuid, date, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_purchase_order(uuid, uuid, uuid, integer, uuid, uuid, date, text, text, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------
-- submit_purchase_order
-- ---------------------------------------------------------------------------
create function public.submit_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_version integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_supplier public.suppliers;
  v_threshold bigint;
  v_needs boolean;
  v_seq bigint;
  v_prefix text;
  v_number text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.manage') then
    raise exception 'You do not have permission to submit purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status <> 'draft' then
    raise exception 'This purchase order was already submitted' using errcode = 'RO003';
  end if;
  if p_version is distinct from v_po.version then
    raise exception 'Someone else changed this purchase order. Reload it and try again.' using errcode = 'RO003';
  end if;
  if not exists (select 1 from public.purchase_order_lines where purchase_order_id = p_po_id) then
    raise exception 'Add at least one item before submitting' using errcode = 'RO003';
  end if;
  select * into v_supplier from public.suppliers where id = v_po.supplier_id;
  if not v_supplier.is_active then
    raise exception '% is archived, so it cannot be ordered from', v_supplier.name using errcode = 'RO003';
  end if;

  select coalesce(
      (select approval_threshold_cents from public.purchasing_settings where business_id = p_business_id),
      500000) into v_threshold;
  v_needs := v_po.total_cents > v_threshold;

  -- The number is taken now, inside this transaction, so it is gap-free; a declined
  -- order that comes back keeps the number it already has.
  if v_po.po_number is null then
    insert into public.invoice_series (business_id) values (p_business_id)
      on conflict (business_id) do nothing;
    update public.invoice_series set next_po_number = next_po_number + 1
      where business_id = p_business_id
      returning po_prefix, next_po_number - 1 into v_prefix, v_seq;
    v_number := v_prefix || '-' || lpad(v_seq::text, 6, '0');
  else
    v_number := v_po.po_number;
    v_seq := v_po.po_seq;
  end if;

  if v_needs then
    update public.purchase_orders set
      status = 'submitted', po_number = v_number, po_seq = v_seq,
      submitted_by = p_actor, submitted_at = now(), approval_required = true,
      approved_by = null, approved_at = null, approved_own = null,
      declined_by = null, declined_at = null, decline_reason = null, updated_at = now()
    where id = p_po_id;
  else
    -- Below the threshold: submitting is approving.
    update public.purchase_orders set
      status = 'approved', po_number = v_number, po_seq = v_seq,
      submitted_by = p_actor, submitted_at = now(), approval_required = false,
      approved_by = p_actor, approved_at = now(), approved_own = true,
      declined_by = null, declined_at = null, decline_reason = null, updated_at = now()
    where id = p_po_id;
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.submitted', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_number, 'total_cents', v_po.total_cents,
                               'needs_approval', v_needs, 'threshold_cents', v_threshold));

  return jsonb_build_object(
    'purchaseOrderId', p_po_id,
    'poNumber', v_number,
    'status', case when v_needs then 'submitted' else 'approved' end,
    'needsApproval', v_needs
  );
end;
$$;

revoke all on function public.submit_purchase_order(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.submit_purchase_order(uuid, uuid, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- approve_purchase_order / decline_purchase_order
-- ---------------------------------------------------------------------------
create function public.approve_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_own boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.approve') then
    raise exception 'You do not have permission to approve purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status <> 'submitted' then
    raise exception 'This purchase order is not waiting for approval' using errcode = 'RO003';
  end if;
  -- Approving your own order is allowed (a sole owner has no one else) but recorded.
  v_own := p_actor = v_po.submitted_by;

  update public.purchase_orders set
    status = 'approved', approved_by = p_actor, approved_at = now(), approved_own = v_own,
    updated_at = now()
  where id = p_po_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.approved', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_po.po_number, 'total_cents', v_po.total_cents,
                               'own_order', v_own));

  return jsonb_build_object('purchaseOrderId', p_po_id, 'status', 'approved', 'ownOrder', v_own);
end;
$$;

revoke all on function public.approve_purchase_order(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.approve_purchase_order(uuid, uuid, uuid) to service_role;

create function public.decline_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_reason text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.approve') then
    raise exception 'You do not have permission to decline purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status <> 'submitted' then
    raise exception 'This purchase order is not waiting for approval' using errcode = 'RO003';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  if v_reason is null then
    raise exception 'Say why you are declining it' using errcode = 'RO004';
  end if;
  if char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;

  -- Back to a draft, so whoever raised it can change it and send it again.
  update public.purchase_orders set
    status = 'draft', declined_by = p_actor, declined_at = now(), decline_reason = v_reason,
    version = version + 1, updated_at = now()
  where id = p_po_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.declined', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_po.po_number, 'reason', v_reason));

  return jsonb_build_object('purchaseOrderId', p_po_id, 'status', 'draft');
end;
$$;

revoke all on function public.decline_purchase_order(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.decline_purchase_order(uuid, uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- cancel_purchase_order
-- ---------------------------------------------------------------------------
create function public.cancel_purchase_order(
  p_actor uuid,
  p_business_id uuid,
  p_po_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_po public.purchase_orders;
  v_reason text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'purchases.manage') then
    raise exception 'You do not have permission to cancel purchase orders' using errcode = 'RO001';
  end if;
  select * into v_po from public.purchase_orders
    where id = p_po_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Purchase order not found' using errcode = 'RO002';
  end if;
  perform private.assert_branch_usable(p_actor, p_business_id, v_po.branch_id, true);
  if v_po.status = 'cancelled' then
    raise exception 'This purchase order is already cancelled' using errcode = 'RO003';
  end if;
  v_reason := nullif(btrim(p_reason), '');
  -- A draft never reached the supplier, so it needs no explanation; anything sent does.
  if v_po.status <> 'draft' and v_reason is null then
    raise exception 'Say why you are cancelling it' using errcode = 'RO004';
  end if;
  if v_reason is not null and char_length(v_reason) > 200 then
    raise exception 'The reason is too long (200 characters at most)' using errcode = 'RO004';
  end if;

  update public.purchase_orders set
    status = 'cancelled', cancelled_by = p_actor, cancelled_at = now(), cancel_reason = v_reason,
    updated_at = now()
  where id = p_po_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'purchase_order.cancelled', 'purchase_order', p_po_id::text,
            jsonb_build_object('po_number', v_po.po_number, 'was', v_po.status, 'reason', v_reason));

  return jsonb_build_object('purchaseOrderId', p_po_id, 'status', 'cancelled');
end;
$$;

revoke all on function public.cancel_purchase_order(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.cancel_purchase_order(uuid, uuid, uuid, text) to service_role;
