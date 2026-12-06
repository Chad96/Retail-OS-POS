-- Phase 7a: customers.
--
-- Customer capture is OPTIONAL: a walk-in sale has no customer. A customer can be
-- attached to a sale at the till, and that link is fixed once the sale exists.
--
-- Privacy (POPIA), by design:
--   * Data minimisation. A customer needs only a name; phone is optional but, where
--     given, unique per business so a cashier can find someone quickly.
--   * Contact and other personal details (email, VAT number, address, notes) live in
--     a SEPARATE table, readable only with customers.manage. A cashier can search,
--     add and pick a customer (name and phone) but cannot read the rest, even by
--     querying the database directly.
--   * Marketing consent is its own recorded choice (who, when) and is never on by
--     default.
--   * Customers are archived, never deleted, so sales keep their meaning. For an
--     erasure request a customer is ANONYMISED: personal fields are blanked and the
--     row is then frozen, while sales and totals stay intact.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('customers.view', 'Search customers and see their name and phone'),
  ('customers.create', 'Add a customer, for example at the till'),
  ('customers.manage',
   'See and edit all customer details, history and notes; archive and anonymise customers');

select private.grant_permission_to_system_roles('customers.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('customers.create', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('customers.manage', array['owner', 'manager']);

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
      'customers.view', 'customers.create', 'customers.manage'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array[
      'business.view', 'branches.view', 'products.view', 'inventory.view',
      'sales.create', 'sales.view',
      'registers.view', 'shifts.operate',
      'customers.view', 'customers.create'
    ]);
end;
$$;

-- ---------------------------------------------------------------------------
-- Customers: the part everyone who sells can see
-- ---------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  -- Normalised by the backend (digits and a leading +), so "082 555 0142" and
  -- "0825550142" are the same number.
  phone text check (phone is null or phone ~ '^\+?[0-9]{7,15}$'),
  is_active boolean not null default true,
  -- Marketing consent is a recorded choice, off until the customer agrees.
  marketing_consent boolean not null default false,
  marketing_consent_at timestamptz,
  marketing_consent_by uuid,
  anonymised_at timestamptz,
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id),
  check (marketing_consent = (marketing_consent_at is not null))
);
create unique index customers_phone_key on public.customers (business_id, phone)
  where phone is not null;
create index customers_name_idx on public.customers (business_id, lower(name));

-- ---------------------------------------------------------------------------
-- Customer details: only for people who may manage customers
-- ---------------------------------------------------------------------------
create table public.customer_details (
  customer_id uuid primary key,
  business_id uuid not null,
  email text check (email is null or char_length(email) <= 254),
  -- For a full tax invoice above the abridged limit, and for customers who are businesses.
  vat_number text check (vat_number is null or char_length(vat_number) between 4 and 20),
  address text check (address is null or char_length(address) <= 300),
  notes text check (notes is null or char_length(notes) <= 1000),
  foreign key (customer_id, business_id) references public.customers (id, business_id)
    on delete cascade
);

-- An anonymised customer is frozen: nothing about it may change again.
create function private.guard_customer() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Customers are archived, never deleted' using errcode = 'RO003';
  end if;
  if old.anonymised_at is not null then
    raise exception 'This customer has been anonymised and cannot change' using errcode = 'RO003';
  end if;
  if new.business_id <> old.business_id or new.id <> old.id then
    raise exception 'A customer cannot move between businesses' using errcode = 'RO003';
  end if;
  return new;
end;
$$;
create trigger customers_guard before update or delete on public.customers
  for each row execute function private.guard_customer();

create function private.guard_customer_details() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.customers c
             where c.id = old.customer_id and c.anonymised_at is not null) then
    raise exception 'This customer has been anonymised and cannot change' using errcode = 'RO003';
  end if;
  return new;
end;
$$;
create trigger customer_details_guard before update on public.customer_details
  for each row execute function private.guard_customer_details();

-- ---------------------------------------------------------------------------
-- The customer on a sale: written once, with the sale, and never changed
-- ---------------------------------------------------------------------------
create table public.sale_customers (
  sale_id uuid primary key,
  business_id uuid not null,
  customer_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (sale_id, business_id) references public.sales (id, business_id),
  foreign key (customer_id, business_id) references public.customers (id, business_id)
);
create index sale_customers_customer_idx on public.sale_customers (business_id, customer_id);

create trigger sale_customers_immutable before update or delete on public.sale_customers
  for each row execute function private.forbid_mutation();

-- ---------------------------------------------------------------------------
-- Row Level Security: read-only for browsers
-- ---------------------------------------------------------------------------
alter table public.customers enable row level security;
alter table public.customer_details enable row level security;
alter table public.sale_customers enable row level security;

create policy customers_select on public.customers
  for select to authenticated using (private.has_permission(business_id, 'customers.view'));
create policy customer_details_select on public.customer_details
  for select to authenticated using (private.has_permission(business_id, 'customers.manage'));
create policy sale_customers_select on public.sale_customers
  for select to authenticated using (private.has_permission(business_id, 'customers.manage'));

grant select on public.customers, public.customer_details, public.sale_customers to authenticated;
revoke update, delete, truncate on public.sale_customers from service_role;
revoke delete, truncate on public.customers from service_role;

-- ---------------------------------------------------------------------------
-- create_sale_for_customer: a sale, and optionally who it was for, in one transaction
-- ---------------------------------------------------------------------------
create function public.create_sale_for_customer(
  p_actor uuid,
  p_business_id uuid,
  p_branch_id uuid,
  p_key text,
  p_items jsonb,
  p_discount jsonb,
  p_payments jsonb,
  p_note text,
  p_customer_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_customer public.customers;
  v_result jsonb;
begin
  if p_customer_id is not null then
    if not private.user_has_permission(p_actor, p_business_id, 'customers.view') then
      raise exception 'You do not have permission to attach a customer' using errcode = 'RO001';
    end if;
    select * into v_customer from public.customers
      where id = p_customer_id and business_id = p_business_id;
    if not found then
      raise exception 'Customer not found' using errcode = 'RO002';
    end if;
    if not v_customer.is_active or v_customer.anonymised_at is not null then
      raise exception 'This customer is archived and cannot be added to a sale'
        using errcode = 'RO003';
    end if;
  end if;

  v_result := public.create_sale(
    p_actor, p_business_id, p_branch_id, p_key, p_items, p_discount, p_payments, p_note
  );

  -- A replayed request has already recorded its customer; the link is never rewritten.
  if p_customer_id is not null and not coalesce((v_result ->> 'replayed')::boolean, false) then
    insert into public.sale_customers (sale_id, business_id, customer_id)
      values ((v_result ->> 'saleId')::uuid, p_business_id, p_customer_id);
  end if;
  return v_result;
end;
$$;

revoke all on function public.create_sale_for_customer(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text, uuid)
  from public, anon, authenticated;
grant execute on function public.create_sale_for_customer(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- customer_summary: visits and spend, after refunds
-- ---------------------------------------------------------------------------
create function public.customer_summary(
  p_actor uuid,
  p_business_id uuid,
  p_customer_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_visits integer;
  v_spent bigint;
  v_refunded bigint;
  v_last timestamptz;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'customers.manage') then
    raise exception 'You do not have permission to see customer history' using errcode = 'RO001';
  end if;
  if not exists (select 1 from public.customers
                 where id = p_customer_id and business_id = p_business_id) then
    raise exception 'Customer not found' using errcode = 'RO002';
  end if;
  select count(*), coalesce(sum(s.total_cents), 0), max(s.created_at)
    into v_visits, v_spent, v_last
    from public.sale_customers sc
    join public.sales s on s.id = sc.sale_id and s.business_id = sc.business_id
    where sc.business_id = p_business_id and sc.customer_id = p_customer_id;
  select coalesce(sum(r.total_cents), 0) into v_refunded
    from public.refunds r
    join public.sale_customers sc on sc.sale_id = r.sale_id and sc.business_id = r.business_id
    where sc.business_id = p_business_id and sc.customer_id = p_customer_id;
  return jsonb_build_object(
    'visits', v_visits,
    'spentCents', v_spent,
    'refundedCents', v_refunded,
    'lastVisitAt', v_last
  );
end;
$$;

revoke all on function public.customer_summary(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_summary(uuid, uuid, uuid) to service_role;
