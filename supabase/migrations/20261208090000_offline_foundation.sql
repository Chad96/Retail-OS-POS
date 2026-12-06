-- Phase 9a: the offline foundation.
--
-- Offline selling is OFF by default and is an explicit business decision. This slice
-- adds the setting and the versioned catalogue snapshot a till downloads to keep
-- locally; it does not yet accept any offline sale (that is 9b).
--
-- Snapshots:
--   * A snapshot is what the till may price from while disconnected: the active
--     catalogue, selling prices, barcodes and the VAT rate in force today. It never
--     contains cost prices, stock quantities or anything about customers.
--   * Every download is recorded (catalogue_snapshots) so that, when an offline sale
--     arrives later, the server can check that the prices the till used really came
--     from a snapshot of this business that was recent enough. The content itself is
--     stored once per distinct catalogue (catalogue_snapshot_data), keyed by hash, so
--     repeated downloads of an unchanged catalogue cost one small row each.
--   * Both tables are immutable and are not readable by browsers; only the backend
--     (service role) reads them.

-- ---------------------------------------------------------------------------
-- Business settings (one row per business, created when first changed)
-- ---------------------------------------------------------------------------
create table public.business_settings (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  offline_sales_enabled boolean not null default false,
  -- How old a downloaded snapshot may be when an offline sale is synced (9b).
  offline_snapshot_max_age_days integer not null default 7
    check (offline_snapshot_max_age_days between 1 and 30),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

alter table public.business_settings enable row level security;
-- People who sell need to know whether offline selling is on; managers change it.
create policy business_settings_select on public.business_settings
  for select to authenticated using (
    private.has_permission(business_id, 'sales.create')
    or private.has_permission(business_id, 'business.manage')
  );
grant select on public.business_settings to authenticated;
grant all on public.business_settings to service_role;
revoke delete, truncate on public.business_settings from service_role;

create function public.set_offline_settings(
  p_actor uuid,
  p_business_id uuid,
  p_enabled boolean,
  p_max_age_days integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.user_has_permission(p_actor, p_business_id, 'business.manage') then
    raise exception 'You do not have permission to change offline settings' using errcode = 'RO001';
  end if;
  if p_max_age_days is null or p_max_age_days < 1 or p_max_age_days > 30 then
    raise exception 'A snapshot can be kept for 1 to 30 days' using errcode = 'RO004';
  end if;

  insert into public.business_settings
    (business_id, offline_sales_enabled, offline_snapshot_max_age_days, updated_by, updated_at)
    values (p_business_id, coalesce(p_enabled, false), p_max_age_days, p_actor, now())
  on conflict (business_id) do update
    set offline_sales_enabled = excluded.offline_sales_enabled,
        offline_snapshot_max_age_days = excluded.offline_snapshot_max_age_days,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'offline_settings.updated', 'business', p_business_id,
            jsonb_build_object('enabled', coalesce(p_enabled, false), 'maxAgeDays', p_max_age_days));

  return jsonb_build_object('enabled', coalesce(p_enabled, false), 'maxAgeDays', p_max_age_days);
end;
$$;
revoke all on function public.set_offline_settings(uuid, uuid, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.set_offline_settings(uuid, uuid, boolean, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Snapshots
-- ---------------------------------------------------------------------------
create table public.catalogue_snapshot_data (
  business_id uuid not null references public.businesses (id) on delete cascade,
  content_hash text not null,
  data jsonb not null,
  item_count integer not null,
  created_at timestamptz not null default now(),
  primary key (business_id, content_hash)
);

create table public.catalogue_snapshots (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  content_hash text not null,
  taken_by uuid not null,
  taken_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (business_id, content_hash)
    references public.catalogue_snapshot_data (business_id, content_hash)
);
create index catalogue_snapshots_business_idx
  on public.catalogue_snapshots (business_id, taken_at desc);

create trigger catalogue_snapshot_data_immutable before update or delete
  on public.catalogue_snapshot_data for each row execute function private.forbid_mutation();
create trigger catalogue_snapshots_immutable before update or delete
  on public.catalogue_snapshots for each row execute function private.forbid_mutation();

-- No policies and no grants to browsers: only the backend reads snapshots.
alter table public.catalogue_snapshot_data enable row level security;
alter table public.catalogue_snapshots enable row level security;
grant all on public.catalogue_snapshot_data, public.catalogue_snapshots to service_role;
revoke update, delete, truncate on public.catalogue_snapshot_data from service_role;
revoke update, delete, truncate on public.catalogue_snapshots from service_role;

-- ---------------------------------------------------------------------------
-- take_catalogue_snapshot: build, record and return the snapshot
-- ---------------------------------------------------------------------------
create function public.take_catalogue_snapshot(p_actor uuid, p_business_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.business_settings;
  v_tz text;
  v_items jsonb;
  v_count integer;
  v_hash text;
  v_id uuid;
  v_taken timestamptz;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'sales.create') then
    raise exception 'You do not have permission to download the offline catalogue'
      using errcode = 'RO001';
  end if;
  select * into v_settings from public.business_settings where business_id = p_business_id;
  if not found or not v_settings.offline_sales_enabled then
    raise exception 'Offline selling is not switched on for this business' using errcode = 'RO003';
  end if;
  select timezone into v_tz from public.businesses where id = p_business_id;

  -- Active, sellable items only: those with a VAT rate in force (as create_sale requires).
  select coalesce(jsonb_agg(jsonb_build_object(
           'variantId', v.id,
           'productId', p.id,
           'name', p.name,
           'variantName', v.name,
           'sku', v.sku,
           'barcodes', coalesce((select jsonb_agg(b.code order by b.code)
                                 from public.barcodes b
                                 where b.variant_id = v.id and b.business_id = v.business_id),
                                '[]'::jsonb),
           'unit', p.unit,
           'tracksStock', p.track_stock,
           'priceCents', v.selling_price_cents,
           'taxCategory', tc.name,
           'taxTreatment', tc.treatment,
           'rateBps', case when tc.treatment = 'standard'
                           then private.current_rate_bps(p_business_id, tc.id) else 0 end,
           'category', coalesce(c.name, '')
         ) order by v.id), '[]'::jsonb),
         count(*)
    into v_items, v_count
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.business_id = v.business_id
    join public.tax_categories tc on tc.id = p.tax_category_id and tc.business_id = p.business_id
    left join public.categories c on c.id = p.category_id and c.business_id = p.business_id
    where v.business_id = p_business_id
      and v.is_active and p.is_active
      and private.current_rate_bps(p_business_id, tc.id) is not null;

  if v_count > 20000 then
    raise exception 'The catalogue is too large to keep offline (over 20 000 items)'
      using errcode = 'RO004';
  end if;

  v_hash := md5(v_items::text);
  insert into public.catalogue_snapshot_data (business_id, content_hash, data, item_count)
    values (p_business_id, v_hash, v_items, v_count)
    on conflict (business_id, content_hash) do nothing;
  insert into public.catalogue_snapshots (business_id, content_hash, taken_by)
    values (p_business_id, v_hash, p_actor)
    returning id, taken_at into v_id, v_taken;

  return jsonb_build_object(
    'snapshotId', v_id,
    'takenAt', v_taken,
    'contentHash', v_hash,
    'businessId', p_business_id,
    'timezone', v_tz,
    'rateAsOf', (now() at time zone v_tz)::date,
    'maxAgeDays', v_settings.offline_snapshot_max_age_days,
    'itemCount', v_count,
    'items', v_items
  );
end;
$$;
revoke all on function public.take_catalogue_snapshot(uuid, uuid) from public, anon, authenticated;
grant execute on function public.take_catalogue_snapshot(uuid, uuid) to service_role;
