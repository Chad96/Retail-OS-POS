-- Phase 2: identity, tenancy (businesses / branches), RBAC, invitations, audit log.
--
-- Security model (read this before changing anything):
--   * A BUSINESS is the tenant boundary. Every tenant-owned row carries
--     business_id, and composite foreign keys (id, business_id) make it
--     impossible at the database level to link rows across businesses.
--   * Row Level Security is enabled on every table and denies by default.
--     The `authenticated` role can only SELECT, and only rows its memberships
--     allow. Browsers therefore cannot write directly, even with a valid JWT.
--   * All writes go through the backend (service_role) - either plain table
--     writes after the backend's own permission check, or the SECURITY DEFINER
--     functions below, which ALSO re-check the actor's permission so the
--     database remains the last line of defence.
--   * Helper functions live in the `private` schema, which is not exposed by
--     the API (supabase/config.toml: schemas = ["public"]).
--
-- Adding a permission later: insert it into public.permissions and call
--   select private.grant_permission_to_system_roles('key', array['owner', ...]);
-- so existing businesses receive it too.

-- ---------------------------------------------------------------------------
-- Schemas and default privileges (deny by default for future objects too)
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;

create function private.set_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  vat_number text check (vat_number is null or char_length(vat_number) between 4 and 20),
  currency_code char(3) not null default 'ZAR',
  timezone text not null default 'Africa/Johannesburg',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 120),
  code text not null check (code ~ '^[A-Za-z0-9-]{2,12}$'),
  address text check (address is null or char_length(address) <= 300),
  phone text check (phone is null or char_length(phone) <= 30),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code),
  unique (id, business_id)
);

create table public.permissions (
  key text primary key check (key ~ '^[a-z]+\.[a-z_]+$'),
  description text not null
);

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
  name text not null check (char_length(btrim(name)) between 2 and 60),
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  unique (business_id, key),
  unique (id, business_id)
);

create table public.role_permissions (
  role_id uuid not null references public.roles (id) on delete cascade,
  permission_key text not null references public.permissions (key) on delete cascade,
  primary key (role_id, permission_key)
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role_id uuid not null,
  status text not null default 'active' check (status in ('active', 'disabled')),
  all_branches boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, user_id),
  unique (id, business_id),
  foreign key (role_id, business_id) references public.roles (id, business_id)
);
create index memberships_user_idx on public.memberships (user_id) where status = 'active';

create table public.membership_branches (
  membership_id uuid not null,
  branch_id uuid not null,
  business_id uuid not null,
  primary key (membership_id, branch_id),
  foreign key (membership_id, business_id)
    references public.memberships (id, business_id) on delete cascade,
  foreign key (branch_id, business_id)
    references public.branches (id, business_id) on delete cascade
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  role_id uuid not null,
  all_branches boolean not null default false,
  branch_ids uuid[] not null default '{}',
  -- Only a SHA-256 hash of the invite token is stored; the token itself is
  -- shown once to the inviter and never persisted.
  token_hash text not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (role_id, business_id) references public.roles (id, business_id)
);
create index invitations_business_idx on public.invitations (business_id, created_at desc);

-- Append-only. No FK on actor/business deletion semantics that would require
-- UPDATEs (which the immutability trigger forbids).
create table public.audit_log (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.businesses (id),
  actor_user_id uuid,
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_business_idx on public.audit_log (business_id, created_at desc);

create function private.forbid_audit_mutation() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only' using errcode = 'RO001';
end;
$$;

create trigger audit_log_immutable_row
  before update or delete on public.audit_log
  for each row execute function private.forbid_audit_mutation();
create trigger audit_log_immutable_truncate
  before truncate on public.audit_log
  for each statement execute function private.forbid_audit_mutation();

create trigger set_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.businesses
  for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.branches
  for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.memberships
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Profile bootstrap from Supabase Auth
-- ---------------------------------------------------------------------------
create function private.handle_new_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), '')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

create function private.sync_user_email() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = lower(new.email) where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function private.sync_user_email();

-- ---------------------------------------------------------------------------
-- Authorisation helpers (SECURITY DEFINER so they can read memberships
-- without recursing into the policies that call them)
-- ---------------------------------------------------------------------------
create function private.user_has_permission(p_user_id uuid, p_business_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.business_id = p_business_id
      and m.user_id = p_user_id
      and m.status = 'active'
      and rp.permission_key = p_permission
  );
$$;

create function private.has_permission(p_business_id uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.user_has_permission((select auth.uid()), p_business_id, p_permission);
$$;

create function private.is_member(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
  );
$$;

create function private.has_branch_access(p_business_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.branches b on b.id = p_branch_id and b.business_id = m.business_id
    where m.business_id = p_business_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and (
        m.all_branches
        or exists (
          select 1 from public.membership_branches mb
          where mb.membership_id = m.id and mb.branch_id = p_branch_id
        )
      )
  );
$$;

-- Can `p_actor` hand out this branch access? Someone with access to every
-- branch can grant anything; someone restricted to specific branches may only
-- grant branches they themselves hold (and never "all branches"), otherwise a
-- branch-restricted manager could widen access beyond their own.
create function private.actor_can_grant_branches(
  p_actor uuid,
  p_business_id uuid,
  p_all_branches boolean,
  p_branch_ids uuid[]
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.memberships m
      where m.business_id = p_business_id and m.user_id = p_actor
        and m.status = 'active' and m.all_branches
    ) then true
    when p_all_branches then false
    else not exists (
      select 1
      from unnest(coalesce(p_branch_ids, '{}'::uuid[])) as wanted(branch_id)
      where not exists (
        select 1
        from public.membership_branches mb
        join public.memberships m on m.id = mb.membership_id
        where m.business_id = p_business_id and m.user_id = p_actor
          and m.status = 'active' and mb.branch_id = wanted.branch_id
      )
    )
  end;
$$;

-- May the current user see this person's profile (name + email)? Only people
-- who share a business with them AND only with employees.view there.
create function private.can_view_profile(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id = (select auth.uid())
    or exists (
      select 1 from public.memberships target
      where target.user_id = p_user_id
        and private.user_has_permission((select auth.uid()), target.business_id, 'employees.view')
    );
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: enabled everywhere, SELECT-only for `authenticated`
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.businesses enable row level security;
alter table public.branches enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.memberships enable row level security;
alter table public.membership_branches enable row level security;
alter table public.invitations enable row level security;
alter table public.audit_log enable row level security;

create policy profiles_select on public.profiles
  for select to authenticated
  using (private.can_view_profile(id));

create policy businesses_select on public.businesses
  for select to authenticated
  using (private.is_member(id));

create policy branches_select on public.branches
  for select to authenticated
  using (private.has_branch_access(business_id, id));

create policy permissions_select on public.permissions
  for select to authenticated
  using (true);

create policy roles_select on public.roles
  for select to authenticated
  using (private.is_member(business_id));

create policy role_permissions_select on public.role_permissions
  for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id));

create policy memberships_select on public.memberships
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.has_permission(business_id, 'employees.view')
  );

create policy membership_branches_select on public.membership_branches
  for select to authenticated
  using (exists (select 1 from public.memberships m where m.id = membership_id));

create policy invitations_select on public.invitations
  for select to authenticated
  using (private.has_permission(business_id, 'employees.manage'));

create policy audit_log_select on public.audit_log
  for select to authenticated
  using (private.has_permission(business_id, 'audit.view'));

-- Table privileges: browsers (anon/authenticated) can at most SELECT.
revoke all on all tables in schema public from anon, authenticated;
grant select on
  public.profiles, public.businesses, public.branches, public.permissions,
  public.roles, public.role_permissions, public.memberships,
  public.membership_branches, public.invitations, public.audit_log
  to authenticated;

grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke update, delete, truncate on public.audit_log from service_role, authenticated, anon;

grant execute on all functions in schema private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Permission catalogue and system roles
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('business.view', 'View business details'),
  ('business.manage', 'Edit business details'),
  ('branches.view', 'View branches'),
  ('branches.manage', 'Create and edit branches'),
  ('employees.view', 'View employees and pending invitations'),
  ('employees.manage', 'Invite employees and change their role, branches and status'),
  ('roles.view', 'View roles and their permissions'),
  ('audit.view', 'View the audit log');

create function private.seed_business_roles(p_business_id uuid) returns void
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
      'roles.view', 'audit.view'
    ]);

  insert into public.role_permissions (role_id, permission_key)
    select v_cashier, unnest(array['business.view', 'branches.view']);
end;
$$;

-- For future migrations that introduce permissions: grants an existing
-- permission to the named system roles in EVERY business.
create function private.grant_permission_to_system_roles(p_permission text, p_role_keys text[])
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.role_permissions (role_id, permission_key)
  select r.id, p_permission
  from public.roles r
  where r.is_system and r.key = any (p_role_keys)
  on conflict do nothing;
$$;

-- ---------------------------------------------------------------------------
-- Atomic operations (callable by service_role only; each re-checks authority)
--
-- Error codes (SQLSTATE) the backend maps to HTTP errors:
--   RO001 forbidden   RO002 not found   RO003 conflict   RO004 invalid request
-- ---------------------------------------------------------------------------
create function public.create_business(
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

create function public.create_invitation(
  p_actor uuid,
  p_business_id uuid,
  p_email text,
  p_role_id uuid,
  p_all_branches boolean,
  p_branch_ids uuid[],
  p_token_hash text,
  p_expires_at timestamptz
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  v_role_key text;
  v_valid_branches uuid[];
  v_id uuid;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'employees.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;

  select key into v_role_key from public.roles where id = p_role_id and business_id = p_business_id;
  if v_role_key is null then
    raise exception 'role not found' using errcode = 'RO002';
  end if;

  -- Only owners may hand out ownership.
  if v_role_key = 'owner' and not exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.business_id = p_business_id and m.user_id = p_actor and m.status = 'active' and r.key = 'owner'
  ) then
    raise exception 'only an owner can invite another owner' using errcode = 'RO001';
  end if;

  select coalesce(array_agg(id), '{}') into v_valid_branches
    from public.branches where business_id = p_business_id and id = any (coalesce(p_branch_ids, '{}'));
  if not p_all_branches and cardinality(v_valid_branches) = 0 then
    raise exception 'choose at least one branch' using errcode = 'RO004';
  end if;

  if not private.actor_can_grant_branches(p_actor, p_business_id, p_all_branches, v_valid_branches) then
    raise exception 'you can only give access to branches you have access to' using errcode = 'RO001';
  end if;

  if exists (
    select 1 from public.memberships m join public.profiles p on p.id = m.user_id
    where m.business_id = p_business_id and lower(p.email) = v_email
  ) then
    raise exception 'this person is already part of the business' using errcode = 'RO003';
  end if;

  update public.invitations set revoked_at = now()
    where business_id = p_business_id and email = v_email
      and accepted_at is null and revoked_at is null;

  insert into public.invitations
    (business_id, email, role_id, all_branches, branch_ids, token_hash, invited_by, expires_at)
    values (p_business_id, v_email, p_role_id, p_all_branches, v_valid_branches,
            p_token_hash, p_actor, p_expires_at)
    returning id into v_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'invitation.created', 'invitation', v_id::text,
            jsonb_build_object('email', v_email, 'role', v_role_key, 'all_branches', p_all_branches));

  return v_id;
end;
$$;

create function public.accept_invitation(p_user_id uuid, p_token_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invitations%rowtype;
  v_email text;
  v_membership uuid;
begin
  select lower(email) into v_email from public.profiles where id = p_user_id;
  if v_email is null then
    raise exception 'unknown user' using errcode = 'RO002';
  end if;

  select * into v_inv from public.invitations where token_hash = p_token_hash for update;
  -- One generic message for every invalid state so tokens cannot be probed.
  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null
     or v_inv.expires_at <= now() or v_inv.email <> v_email then
    raise exception 'invitation is invalid or has expired' using errcode = 'RO002';
  end if;

  insert into public.memberships (business_id, user_id, role_id, all_branches)
    values (v_inv.business_id, p_user_id, v_inv.role_id, v_inv.all_branches)
    returning id into v_membership;  -- unique(business_id, user_id) => RO003-style conflict (23505)

  insert into public.membership_branches (membership_id, branch_id, business_id)
    select v_membership, b.id, b.business_id
    from public.branches b
    where b.business_id = v_inv.business_id and b.id = any (v_inv.branch_ids)
      and not v_inv.all_branches;

  update public.invitations set accepted_at = now(), accepted_by = p_user_id where id = v_inv.id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (v_inv.business_id, p_user_id, 'invitation.accepted', 'membership', v_membership::text,
            jsonb_build_object('invitation_id', v_inv.id));

  return v_inv.business_id;
end;
$$;

create function public.update_membership(
  p_actor uuid,
  p_business_id uuid,
  p_membership_id uuid,
  p_role_id uuid default null,
  p_status text default null,
  p_all_branches boolean default null,
  p_branch_ids uuid[] default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.memberships%rowtype;
  v_old_role_key text;
  v_new_role_key text;
  v_new_role uuid;
  v_new_status text;
  v_actor_is_owner boolean;
  v_remaining_owners integer;
  v_all_branches boolean;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'employees.manage') then
    raise exception 'forbidden' using errcode = 'RO001';
  end if;

  if p_status is not null and p_status not in ('active', 'disabled') then
    raise exception 'invalid status' using errcode = 'RO004';
  end if;

  -- Serialise concurrent changes to this business's owners (last-owner rule).
  perform 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.business_id = p_business_id and r.key = 'owner' for update of m;

  select * into v_target from public.memberships
    where id = p_membership_id and business_id = p_business_id for update;
  if not found then
    raise exception 'member not found' using errcode = 'RO002';
  end if;

  select key into v_old_role_key from public.roles where id = v_target.role_id;
  v_new_role := coalesce(p_role_id, v_target.role_id);
  select key into v_new_role_key from public.roles where id = v_new_role and business_id = p_business_id;
  if v_new_role_key is null then
    raise exception 'role not found' using errcode = 'RO002';
  end if;
  v_new_status := coalesce(p_status, v_target.status);

  if v_target.user_id = p_actor and (v_new_role <> v_target.role_id or v_new_status <> v_target.status) then
    raise exception 'you cannot change your own role or status' using errcode = 'RO001';
  end if;

  select exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
    where m.business_id = p_business_id and m.user_id = p_actor and m.status = 'active' and r.key = 'owner'
  ) into v_actor_is_owner;

  if (v_old_role_key = 'owner' or v_new_role_key = 'owner') and not v_actor_is_owner
     and (v_new_role <> v_target.role_id or v_new_status <> v_target.status) then
    raise exception 'only an owner can change ownership or an owner''s access' using errcode = 'RO001';
  end if;

  -- A business must always keep at least one active owner.
  if v_old_role_key = 'owner' and v_target.status = 'active'
     and (v_new_role_key <> 'owner' or v_new_status <> 'active') then
    select count(*) into v_remaining_owners
      from public.memberships m join public.roles r on r.id = m.role_id
      where m.business_id = p_business_id and r.key = 'owner' and m.status = 'active'
        and m.id <> v_target.id;
    if v_remaining_owners = 0 then
      raise exception 'a business needs at least one active owner' using errcode = 'RO003';
    end if;
  end if;

  v_all_branches := coalesce(p_all_branches, v_target.all_branches);

  if (p_branch_ids is not null or p_all_branches is not null)
     and not private.actor_can_grant_branches(p_actor, p_business_id, v_all_branches, p_branch_ids) then
    raise exception 'you can only give access to branches you have access to' using errcode = 'RO001';
  end if;

  update public.memberships
    set role_id = v_new_role, status = v_new_status, all_branches = v_all_branches
    where id = v_target.id;

  if p_branch_ids is not null or p_all_branches is not null then
    delete from public.membership_branches where membership_id = v_target.id;
    if not v_all_branches then
      insert into public.membership_branches (membership_id, branch_id, business_id)
        select v_target.id, b.id, b.business_id
        from public.branches b
        where b.business_id = p_business_id and b.id = any (coalesce(p_branch_ids, '{}'));
    end if;
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'membership.updated', 'membership', v_target.id::text,
            jsonb_build_object(
              'role_from', v_old_role_key, 'role_to', v_new_role_key,
              'status_from', v_target.status, 'status_to', v_new_status,
              'all_branches', v_all_branches));
end;
$$;

revoke all on function public.create_business(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.create_invitation(uuid, uuid, text, uuid, boolean, uuid[], text, timestamptz) from public, anon, authenticated;
revoke all on function public.accept_invitation(uuid, text) from public, anon, authenticated;
revoke all on function public.update_membership(uuid, uuid, uuid, uuid, text, boolean, uuid[]) from public, anon, authenticated;

grant execute on function public.create_business(uuid, text, text, text, text) to service_role;
grant execute on function public.create_invitation(uuid, uuid, text, uuid, boolean, uuid[], text, timestamptz) to service_role;
grant execute on function public.accept_invitation(uuid, text) to service_role;
grant execute on function public.update_membership(uuid, uuid, uuid, uuid, text, boolean, uuid[]) to service_role;
