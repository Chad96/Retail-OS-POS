-- Phase 3a: product catalogue (categories, VAT, products, variants, barcodes).
--
-- Design notes
--   * Money is stored as integer cents (bigint) - never floating point.
--     Selling prices are VAT-INCLUSIVE (the South African shelf price); the VAT
--     portion is derived from the product's tax category at the time it is needed.
--   * VAT is data, not code. tax_categories hold a treatment (standard /
--     zero_rated / exempt) and tax_rates holds DATED, append-only rates, so a
--     rate change never rewrites history. Nothing in application code assumes
--     a rate; the default seeded below is only a starting value owners can
--     supersede in Settings. Confirm rates against current SARS guidance.
--   * Every sellable item is a VARIANT. A simple product has one default
--     variant. A barcode or SKU resolves to exactly one variant.
--   * Cost prices live in their own table (variant_costs) with a stricter
--     permission, so cashiers cannot read margins directly from the database.
--   * Catalogue rows carry updated_at and a version, and are archived rather
--     than deleted, so the Phase 9 offline cache can sync changes and notice
--     removals.
--   * Same security model as Phase 2: business_id + composite foreign keys,
--     RLS select-only for `authenticated`, writes through the backend
--     (service role) and SECURITY DEFINER functions that re-check authority.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('products.view', 'View products, categories, barcodes, prices and VAT categories'),
  ('products.view_costs', 'View cost prices'),
  ('products.manage', 'Create and edit products, variants, barcodes and categories');

select private.grant_permission_to_system_roles('products.view', array['owner', 'manager', 'cashier']);
select private.grant_permission_to_system_roles('products.view_costs', array['owner', 'manager']);
select private.grant_permission_to_system_roles('products.manage', array['owner', 'manager']);

-- New businesses must receive the new permissions too: refresh the seed.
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
      'products.view', 'products.view_costs', 'products.manage'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array['business.view', 'branches.view', 'products.view']);
end;
$$;

-- ---------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------
create function private.forbid_mutation() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'RO001';
end;
$$;

-- Bumps updated_at and the sync version on every change.
create function private.touch_catalogue_row() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  new.version = old.version + 1;
  return new;
end;
$$;

-- Turns a unique-index name into a message safe to show users.
create function private.unique_violation_message(p_constraint text) returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_constraint like '%variants_business_sku%' then 'That SKU is already used by another item'
    when p_constraint like '%barcodes_business_code%' then 'That barcode is already assigned to another item'
    when p_constraint like '%categories_business_name%' then 'A category with that name already exists'
    when p_constraint like '%tax_categories_business_name%' then 'A VAT category with that name already exists'
    else 'That value is already in use'
  end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.tax_categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  treatment text not null check (treatment in ('standard', 'zero_rated', 'exempt')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);
create unique index tax_categories_business_name_key
  on public.tax_categories (business_id, lower(name));

-- Dated, append-only rates. The rate in force on a day is the one with the
-- latest effective_from on or before that day.
create table public.tax_rates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  tax_category_id uuid not null,
  rate_bps integer not null check (rate_bps between 0 and 10000), -- basis points: 1500 = 15%
  effective_from date not null check (effective_from >= date '2000-01-01'),
  created_by uuid, -- no FK: history must survive user deletion
  created_at timestamptz not null default now(),
  unique (tax_category_id, effective_from),
  foreign key (tax_category_id, business_id)
    references public.tax_categories (id, business_id) on delete cascade
);
create trigger tax_rates_append_only before update or delete on public.tax_rates
  for each row execute function private.forbid_mutation();

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id)
);
create unique index categories_business_name_key on public.categories (business_id, lower(name));

create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 160),
  description text check (description is null or char_length(description) <= 2000),
  category_id uuid,
  tax_category_id uuid not null,
  unit text not null default 'each'
    check (unit in ('each', 'kg', 'g', 'l', 'ml', 'm', 'box', 'pack')),
  track_stock boolean not null default true,
  is_active boolean not null default true,
  version integer not null default 1,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (category_id, business_id) references public.categories (id, business_id),
  foreign key (tax_category_id, business_id) references public.tax_categories (id, business_id)
);
create index products_business_name_idx on public.products (business_id, lower(name));
create index products_business_category_idx on public.products (business_id, category_id);
create trigger products_touch before update on public.products
  for each row execute function private.touch_catalogue_row();

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  product_id uuid not null,
  name text not null default '' check (char_length(name) <= 80),
  sku text not null check (sku ~ '^[A-Za-z0-9._/-]{1,40}$'),
  selling_price_cents bigint not null check (selling_price_cents between 0 and 9999999999),
  is_default boolean not null default false,
  is_active boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (product_id, business_id)
    references public.products (id, business_id) on delete cascade
);
create unique index product_variants_business_sku_key
  on public.product_variants (business_id, lower(sku));
create unique index product_variants_one_default on public.product_variants (product_id)
  where is_default;
create index product_variants_product_idx on public.product_variants (product_id);
create trigger product_variants_touch before update on public.product_variants
  for each row execute function private.touch_catalogue_row();

-- Kept apart from product_variants so it can have a stricter read policy.
create table public.variant_costs (
  variant_id uuid primary key,
  business_id uuid not null,
  cost_price_cents bigint not null default 0 check (cost_price_cents between 0 and 9999999999),
  updated_at timestamptz not null default now(),
  foreign key (variant_id, business_id)
    references public.product_variants (id, business_id) on delete cascade
);

create table public.barcodes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  variant_id uuid not null,
  code text not null check (code ~ '^[A-Za-z0-9._-]{3,64}$'),
  created_at timestamptz not null default now(),
  foreign key (variant_id, business_id)
    references public.product_variants (id, business_id) on delete cascade
);
create unique index barcodes_business_code_key on public.barcodes (business_id, code);
create index barcodes_variant_idx on public.barcodes (variant_id);

create trigger set_updated_at before update on public.categories
  for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.tax_categories
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: select-only for browsers, gated by permission
-- ---------------------------------------------------------------------------
alter table public.tax_categories enable row level security;
alter table public.tax_rates enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.variant_costs enable row level security;
alter table public.barcodes enable row level security;

create policy tax_categories_select on public.tax_categories
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
create policy tax_rates_select on public.tax_rates
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
create policy categories_select on public.categories
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
create policy products_select on public.products
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
create policy product_variants_select on public.product_variants
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
create policy barcodes_select on public.barcodes
  for select to authenticated using (private.has_permission(business_id, 'products.view'));
-- Cost prices need their own, stricter permission.
create policy variant_costs_select on public.variant_costs
  for select to authenticated using (private.has_permission(business_id, 'products.view_costs'));

grant select on
  public.tax_categories, public.tax_rates, public.categories, public.products,
  public.product_variants, public.variant_costs, public.barcodes
  to authenticated;
grant all on
  public.tax_categories, public.tax_rates, public.categories, public.products,
  public.product_variants, public.variant_costs, public.barcodes
  to service_role;
revoke update, delete, truncate on public.tax_rates from service_role;

-- ---------------------------------------------------------------------------
-- Default VAT categories
-- ---------------------------------------------------------------------------
-- STARTING VALUES ONLY. Owners supersede them with dated rates in Settings and
-- no application code reads these numbers. Verify against current SARS
-- guidance before commercial use.
create function private.seed_default_tax_categories(p_business_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_standard uuid;
  v_zero uuid;
  v_exempt uuid;
begin
  insert into public.tax_categories (business_id, name, treatment)
    values (p_business_id, 'Standard rate', 'standard') returning id into v_standard;
  insert into public.tax_categories (business_id, name, treatment)
    values (p_business_id, 'Zero-rated', 'zero_rated') returning id into v_zero;
  insert into public.tax_categories (business_id, name, treatment)
    values (p_business_id, 'Exempt', 'exempt') returning id into v_exempt;

  insert into public.tax_rates (business_id, tax_category_id, rate_bps, effective_from) values
    (p_business_id, v_standard, 1500, date '2018-04-01'),
    (p_business_id, v_zero, 0, date '2000-01-01'),
    (p_business_id, v_exempt, 0, date '2000-01-01');
end;
$$;

-- Existing businesses get the defaults too.
do $$
declare
  v_business record;
begin
  for v_business in
    select b.id from public.businesses b
    where not exists (select 1 from public.tax_categories t where t.business_id = b.id)
  loop
    perform private.seed_default_tax_categories(v_business.id);
  end loop;
end;
$$;

-- create_business now also seeds the VAT categories (body otherwise unchanged).
create or replace function public.create_business(
  p_actor uuid,
  p_name text,
  p_vat_number text,
  p_branch_name text,
  p_branch_code text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_business uuid;
  v_branch uuid;
  v_owner_role uuid;
begin
  if not exists (select 1 from public.profiles where id = p_actor) then
    raise exception 'unknown user' using errcode = 'RO002';
  end if;

  insert into public.businesses (name, vat_number, created_by)
    values (btrim(p_name), nullif(btrim(p_vat_number), ''), p_actor)
    returning id into v_business;

  perform private.seed_business_roles(v_business);
  perform private.seed_default_tax_categories(v_business);
  select id into v_owner_role from public.roles where business_id = v_business and key = 'owner';

  insert into public.branches (business_id, name, code)
    values (v_business, btrim(p_branch_name), upper(btrim(p_branch_code)))
    returning id into v_branch;

  insert into public.memberships (business_id, user_id, role_id, all_branches)
    values (v_business, p_actor, v_owner_role, true);

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (v_business, p_actor, 'business.created', 'business', v_business::text,
            jsonb_build_object('name', btrim(p_name), 'first_branch_id', v_branch));

  return v_business;
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic operations (service_role only; each re-checks the actor's authority)
-- Error codes: RO001 forbidden, RO002 not found, RO003 conflict, RO004 invalid
-- ---------------------------------------------------------------------------

create function public.create_tax_category(
  p_actor uuid,
  p_business_id uuid,
  p_name text,
  p_treatment text,
  p_rate_bps integer,
  p_effective_from date
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'business.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  if p_treatment <> 'standard' and p_rate_bps <> 0 then
    raise exception 'zero-rated and exempt categories must have a 0%% rate' using errcode = 'RO004';
  end if;
  if p_treatment = 'standard' and p_rate_bps < 1 then
    raise exception 'a standard-rated category needs a rate above 0%%' using errcode = 'RO004';
  end if;
  if p_effective_from > current_date + 730 then
    raise exception 'the effective date is too far in the future' using errcode = 'RO004';
  end if;

  insert into public.tax_categories (business_id, name, treatment)
    values (p_business_id, btrim(p_name), p_treatment) returning id into v_id;
  insert into public.tax_rates (business_id, tax_category_id, rate_bps, effective_from, created_by)
    values (p_business_id, v_id, p_rate_bps, p_effective_from, p_actor);

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'tax_category.created', 'tax_category', v_id::text,
            jsonb_build_object('name', btrim(p_name), 'treatment', p_treatment,
                               'rate_bps', p_rate_bps, 'effective_from', p_effective_from));
  return v_id;
exception when unique_violation then
  raise exception 'A VAT category with that name already exists' using errcode = 'RO003';
end;
$$;

-- Adds a NEW dated rate; existing rates are never changed.
create function public.set_tax_rate(
  p_actor uuid,
  p_business_id uuid,
  p_category_id uuid,
  p_rate_bps integer,
  p_effective_from date
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_treatment text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'business.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  select treatment into v_treatment from public.tax_categories
    where id = p_category_id and business_id = p_business_id;
  if v_treatment is null then
    raise exception 'VAT category not found' using errcode = 'RO002';
  end if;
  if v_treatment <> 'standard' and p_rate_bps <> 0 then
    raise exception 'zero-rated and exempt categories must have a 0%% rate' using errcode = 'RO004';
  end if;
  if v_treatment = 'standard' and p_rate_bps < 1 then
    raise exception 'a standard-rated category needs a rate above 0%%' using errcode = 'RO004';
  end if;
  if p_effective_from > current_date + 730 then
    raise exception 'the effective date is too far in the future' using errcode = 'RO004';
  end if;

  insert into public.tax_rates (business_id, tax_category_id, rate_bps, effective_from, created_by)
    values (p_business_id, p_category_id, p_rate_bps, p_effective_from, p_actor);

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'tax_rate.set', 'tax_category', p_category_id::text,
            jsonb_build_object('rate_bps', p_rate_bps, 'effective_from', p_effective_from));
exception when unique_violation then
  raise exception 'A rate is already set for that date' using errcode = 'RO003';
end;
$$;

create function public.create_product(
  p_actor uuid,
  p_business_id uuid,
  p_name text,
  p_description text,
  p_category_id uuid,
  p_tax_category_id uuid,
  p_unit text,
  p_track_stock boolean,
  p_sku text,
  p_variant_name text,
  p_selling_price_cents bigint,
  p_cost_price_cents bigint,
  p_barcodes text[]
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid;
  v_variant uuid;
  v_code text;
  v_constraint text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  if cardinality(coalesce(p_barcodes, '{}'::text[])) > 20 then
    raise exception 'a variant can have at most 20 barcodes' using errcode = 'RO004';
  end if;

  insert into public.products
    (business_id, name, description, category_id, tax_category_id, unit, track_stock, created_by)
    values (p_business_id, btrim(p_name), nullif(btrim(p_description), ''), p_category_id,
            p_tax_category_id, p_unit, p_track_stock, p_actor)
    returning id into v_product;

  insert into public.product_variants
    (business_id, product_id, name, sku, selling_price_cents, is_default)
    values (p_business_id, v_product, btrim(coalesce(p_variant_name, '')), btrim(p_sku),
            p_selling_price_cents, true)
    returning id into v_variant;

  insert into public.variant_costs (variant_id, business_id, cost_price_cents)
    values (v_variant, p_business_id, coalesce(p_cost_price_cents, 0));

  foreach v_code in array coalesce(p_barcodes, '{}'::text[]) loop
    insert into public.barcodes (business_id, variant_id, code)
      values (p_business_id, v_variant, btrim(v_code));
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'product.created', 'product', v_product::text,
            jsonb_build_object('name', btrim(p_name), 'sku', btrim(p_sku),
                               'selling_price_cents', p_selling_price_cents));

  return jsonb_build_object('product_id', v_product, 'variant_id', v_variant);
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

create function public.add_variant(
  p_actor uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_name text,
  p_sku text,
  p_selling_price_cents bigint,
  p_cost_price_cents bigint,
  p_barcodes text[]
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_variant uuid;
  v_code text;
  v_constraint text;
  v_count integer;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  perform 1 from public.products where id = p_product_id and business_id = p_business_id for update;
  if not found then
    raise exception 'product not found' using errcode = 'RO002';
  end if;
  select count(*) into v_count from public.product_variants where product_id = p_product_id;
  if v_count >= 100 then
    raise exception 'a product can have at most 100 variants' using errcode = 'RO004';
  end if;
  if cardinality(coalesce(p_barcodes, '{}'::text[])) > 20 then
    raise exception 'a variant can have at most 20 barcodes' using errcode = 'RO004';
  end if;

  insert into public.product_variants
    (business_id, product_id, name, sku, selling_price_cents, is_default)
    values (p_business_id, p_product_id, btrim(coalesce(p_name, '')), btrim(p_sku),
            p_selling_price_cents, false)
    returning id into v_variant;
  insert into public.variant_costs (variant_id, business_id, cost_price_cents)
    values (v_variant, p_business_id, coalesce(p_cost_price_cents, 0));
  foreach v_code in array coalesce(p_barcodes, '{}'::text[]) loop
    insert into public.barcodes (business_id, variant_id, code)
      values (p_business_id, v_variant, btrim(v_code));
  end loop;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'variant.created', 'variant', v_variant::text,
            jsonb_build_object('product_id', p_product_id, 'sku', btrim(p_sku),
                               'selling_price_cents', p_selling_price_cents));
  return v_variant;
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

-- p_patch carries only the fields to change: name, description, category_id,
-- tax_category_id, unit, track_stock, is_active. category_id may be null.
create function public.update_product(
  p_actor uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_patch jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.products%rowtype;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  select * into v_old from public.products
    where id = p_product_id and business_id = p_business_id for update;
  if not found then
    raise exception 'product not found' using errcode = 'RO002';
  end if;

  update public.products set
    name = case when p_patch ? 'name' then btrim(p_patch ->> 'name') else name end,
    description = case when p_patch ? 'description'
      then nullif(btrim(p_patch ->> 'description'), '') else description end,
    category_id = case when p_patch ? 'category_id'
      then (p_patch ->> 'category_id')::uuid else category_id end,
    tax_category_id = case when p_patch ? 'tax_category_id'
      then (p_patch ->> 'tax_category_id')::uuid else tax_category_id end,
    unit = case when p_patch ? 'unit' then p_patch ->> 'unit' else unit end,
    track_stock = case when p_patch ? 'track_stock'
      then (p_patch ->> 'track_stock')::boolean else track_stock end,
    is_active = case when p_patch ? 'is_active'
      then (p_patch ->> 'is_active')::boolean else is_active end
  where id = p_product_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'product.updated', 'product', p_product_id::text,
            jsonb_build_object(
              'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(p_patch) k),
              'tax_category_from', v_old.tax_category_id,
              'tax_category_to', (select tax_category_id from public.products where id = p_product_id),
              'is_active_from', v_old.is_active,
              'is_active_to', (select is_active from public.products where id = p_product_id)));
end;
$$;

-- p_patch: name, sku, selling_price_cents, cost_price_cents, is_active.
-- Price and cost changes are recorded with before/after values.
create function public.update_variant(
  p_actor uuid,
  p_business_id uuid,
  p_variant_id uuid,
  p_patch jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.product_variants%rowtype;
  v_old_cost bigint;
  v_new_price bigint;
  v_new_cost bigint;
  v_constraint text;
  v_meta jsonb := '{}'::jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;
  -- You cannot change a figure you are not allowed to see.
  if p_patch ? 'cost_price_cents'
     and not private.user_has_permission(p_actor, p_business_id, 'products.view_costs') then
    raise exception 'you are not allowed to change cost prices' using errcode = 'RO001';
  end if;

  select * into v_old from public.product_variants
    where id = p_variant_id and business_id = p_business_id for update;
  if not found then
    raise exception 'variant not found' using errcode = 'RO002';
  end if;
  select cost_price_cents into v_old_cost from public.variant_costs where variant_id = p_variant_id;

  update public.product_variants set
    name = case when p_patch ? 'name' then btrim(coalesce(p_patch ->> 'name', '')) else name end,
    sku = case when p_patch ? 'sku' then btrim(p_patch ->> 'sku') else sku end,
    selling_price_cents = case when p_patch ? 'selling_price_cents'
      then (p_patch ->> 'selling_price_cents')::bigint else selling_price_cents end,
    is_active = case when p_patch ? 'is_active'
      then (p_patch ->> 'is_active')::boolean else is_active end
  where id = p_variant_id
  returning selling_price_cents into v_new_price;

  if p_patch ? 'cost_price_cents' then
    v_new_cost := (p_patch ->> 'cost_price_cents')::bigint;
    insert into public.variant_costs (variant_id, business_id, cost_price_cents)
      values (p_variant_id, p_business_id, v_new_cost)
      on conflict (variant_id) do update
        set cost_price_cents = excluded.cost_price_cents, updated_at = now();
  end if;

  if v_new_price is distinct from v_old.selling_price_cents then
    v_meta := v_meta || jsonb_build_object('price_from', v_old.selling_price_cents, 'price_to', v_new_price);
  end if;
  if v_new_cost is not null and v_new_cost is distinct from v_old_cost then
    v_meta := v_meta || jsonb_build_object('cost_from', v_old_cost, 'cost_to', v_new_cost);
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'variant.updated', 'variant', p_variant_id::text,
            v_meta || jsonb_build_object(
              'fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(p_patch) k)));
exception when unique_violation then
  get stacked diagnostics v_constraint = constraint_name;
  raise exception '%', private.unique_violation_message(v_constraint) using errcode = 'RO003';
end;
$$;

-- ---------------------------------------------------------------------------
-- Product search (read-only, runs AS THE CALLER so Row Level Security applies)
-- ---------------------------------------------------------------------------
-- Escapes LIKE wildcards so user text is matched literally.
create function private.escape_like(p_text text) returns text
language sql
immutable
set search_path = ''
as $$
  select replace(replace(replace(p_text, '\', '\\'), '%', '\%'), '_', '\_');
$$;

-- Matches product name or SKU anywhere, or a barcode by prefix, with an exact
-- total for pagination. SECURITY INVOKER: a caller only ever matches rows
-- their own permissions allow, whatever business id they pass.
create function public.search_products(
  p_business_id uuid,
  p_query text default null,
  p_category_id uuid default null,
  p_status text default 'active',
  p_limit integer default 25,
  p_offset integer default 0
) returns table (product_id uuid, total_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with term as (
    select nullif(btrim(p_query), '') as raw,
           private.escape_like(nullif(btrim(p_query), '')) as escaped
  ),
  matches as (
    select p.id, lower(p.name) as sort_name
    from public.products p, term
    where p.business_id = p_business_id
      and (p_category_id is null or p.category_id = p_category_id)
      and (
        p_status = 'all'
        or (p_status = 'active' and p.is_active)
        or (p_status = 'archived' and not p.is_active)
      )
      and (
        term.raw is null
        or p.name ilike '%' || term.escaped || '%'
        or exists (
          select 1 from public.product_variants v
          where v.product_id = p.id and v.sku ilike '%' || term.escaped || '%'
        )
        or exists (
          select 1
          from public.product_variants v
          join public.barcodes b on b.variant_id = v.id
          where v.product_id = p.id and b.code ilike term.escaped || '%'
        )
      )
  )
  select m.id, count(*) over ()
  from matches m
  order by m.sort_name, m.id
  limit least(greatest(p_limit, 1), 100)
  offset greatest(p_offset, 0);
$$;

revoke all on function public.search_products(uuid, text, uuid, text, integer, integer) from public, anon;
grant execute on function public.search_products(uuid, text, uuid, text, integer, integer) to authenticated, service_role;

-- Callable by the backend only.
revoke all on function public.create_tax_category(uuid, uuid, text, text, integer, date) from public, anon, authenticated;
revoke all on function public.set_tax_rate(uuid, uuid, uuid, integer, date) from public, anon, authenticated;
revoke all on function public.create_product(uuid, uuid, text, text, uuid, uuid, text, boolean, text, text, bigint, bigint, text[]) from public, anon, authenticated;
revoke all on function public.add_variant(uuid, uuid, uuid, text, text, bigint, bigint, text[]) from public, anon, authenticated;
revoke all on function public.update_product(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.update_variant(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

grant execute on function public.create_tax_category(uuid, uuid, text, text, integer, date) to service_role;
grant execute on function public.set_tax_rate(uuid, uuid, uuid, integer, date) to service_role;
grant execute on function public.create_product(uuid, uuid, text, text, uuid, uuid, text, boolean, text, text, bigint, bigint, text[]) to service_role;
grant execute on function public.add_variant(uuid, uuid, uuid, text, text, bigint, bigint, text[]) to service_role;
grant execute on function public.update_product(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.update_variant(uuid, uuid, uuid, jsonb) to service_role;
