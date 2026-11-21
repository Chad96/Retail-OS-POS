-- Phase 3c (part 2): bulk product import.
--
-- One function applies a whole, already-validated file inside a single
-- transaction, reusing the same create_product / update_product /
-- update_variant functions the screens use, so every rule they enforce
-- (permissions, unique SKUs and barcodes, price limits, audit entries) applies
-- to imported rows too. Any problem names the row and nothing is imported.
--
-- A preview runs exactly the same work and then rolls it back: the function
-- raises RO005 whose message is the JSON result. That guarantees a preview
-- can never write, and always reports what a real import would do, including
-- conflicts that only the database can see.

create function public.import_products(
  p_actor uuid,
  p_business_id uuid,
  p_rows jsonb,
  p_update_existing boolean,
  p_dry_run boolean
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_line integer := 0;
  v_count integer;
  v_default_tax uuid;
  v_tax uuid;
  v_category uuid;
  v_name text;
  v_variant uuid;
  v_product uuid;
  v_code text;
  v_patch jsonb;
  v_created integer := 0;
  v_updated integer := 0;
  v_skipped integer := 0;
  v_categories_created integer := 0;
  v_result jsonb;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'You do not have permission to import products' using errcode = 'RO001';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'The file has no rows to import' using errcode = 'RO004';
  end if;
  v_count := jsonb_array_length(p_rows);
  if v_count < 1 or v_count > 2000 then
    raise exception 'A file can have between 1 and 2000 products' using errcode = 'RO004';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where r ->> 'costCents' is not null)
     and not private.user_has_permission(p_actor, p_business_id, 'products.view_costs') then
    raise exception 'You are not allowed to import cost prices. Remove the cost column.'
      using errcode = 'RO001';
  end if;

  select id into v_default_tax from public.tax_categories
    where business_id = p_business_id and treatment = 'standard' and is_active
    order by created_at limit 1;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_line := coalesce((v_row ->> 'line')::integer, v_line + 1);
    begin
      -- Category: found by name, created if new, refused if archived.
      v_category := null;
      v_name := nullif(btrim(v_row ->> 'category'), '');
      if v_name is not null then
        select c.id into v_category from public.categories c
          where c.business_id = p_business_id and lower(c.name) = lower(v_name);
        if v_category is null then
          insert into public.categories (business_id, name) values (p_business_id, v_name)
            returning id into v_category;
          v_categories_created := v_categories_created + 1;
        elsif not exists (
          select 1 from public.categories where id = v_category and is_active
        ) then
          raise exception 'The category "%" is archived', v_name using errcode = 'RO003';
        end if;
      end if;

      -- VAT category: found by name, or the standard one when left empty.
      v_name := nullif(btrim(v_row ->> 'vatCategory'), '');
      if v_name is null then
        v_tax := v_default_tax;
        if v_tax is null then
          raise exception 'There is no active standard VAT category' using errcode = 'RO003';
        end if;
      else
        select id into v_tax from public.tax_categories
          where business_id = p_business_id and is_active and lower(name) = lower(v_name);
        if v_tax is null then
          raise exception 'Unknown VAT category "%"', v_name using errcode = 'RO004';
        end if;
      end if;

      select v.id, v.product_id into v_variant, v_product
        from public.product_variants v
        where v.business_id = p_business_id and lower(v.sku) = lower(v_row ->> 'sku');

      if v_variant is not null then
        -- The SKU already exists: update it, or leave it alone.
        if not p_update_existing then
          v_skipped := v_skipped + 1;
          continue;
        end if;

        perform public.update_product(p_actor, p_business_id, v_product, jsonb_build_object(
          'name', v_row ->> 'name',
          'category_id', v_category,
          'tax_category_id', v_tax,
          'unit', v_row ->> 'unit',
          'track_stock', (v_row ->> 'trackStock')::boolean
        ));

        v_patch := jsonb_build_object(
          'name', coalesce(v_row ->> 'variantName', ''),
          'selling_price_cents', (v_row ->> 'priceCents')::bigint
        );
        if v_row ->> 'costCents' is not null then
          v_patch := v_patch || jsonb_build_object('cost_price_cents', (v_row ->> 'costCents')::bigint);
        end if;
        perform public.update_variant(p_actor, p_business_id, v_variant, v_patch);

        -- Add listed barcodes; existing ones are kept. A code that belongs to
        -- a different item is refused.
        for v_code in select jsonb_array_elements_text(coalesce(v_row -> 'barcodes', '[]'::jsonb)) loop
          insert into public.barcodes (business_id, variant_id, code)
            values (p_business_id, v_variant, v_code)
            on conflict (business_id, code) do nothing;
          if not exists (
            select 1 from public.barcodes
            where business_id = p_business_id and code = v_code and variant_id = v_variant
          ) then
            raise exception 'The barcode % is already used by another item', v_code using errcode = 'RO003';
          end if;
        end loop;
        v_updated := v_updated + 1;
      else
        perform public.create_product(
          p_actor, p_business_id,
          v_row ->> 'name',
          null,
          v_category,
          v_tax,
          v_row ->> 'unit',
          (v_row ->> 'trackStock')::boolean,
          v_row ->> 'sku',
          coalesce(v_row ->> 'variantName', ''),
          (v_row ->> 'priceCents')::bigint,
          coalesce((v_row ->> 'costCents')::bigint, 0),
          coalesce(
            (select array_agg(c) from jsonb_array_elements_text(coalesce(v_row -> 'barcodes', '[]'::jsonb)) c),
            '{}'::text[]
          )
        );
        v_created := v_created + 1;
      end if;
    exception when others then
      -- Say which row failed. Our own errors keep their meaning; a database
      -- constraint becomes a plain "already used" message.
      raise exception 'Row %: %', v_line,
        case when sqlstate = '23505' then 'That SKU or barcode is already used by another item'
             when sqlstate = '22P02' then 'A value in this row is not valid'
             else sqlerrm end
        using errcode = case when sqlstate like 'RO%' then sqlstate
                             when sqlstate = '23505' then 'RO003'
                             else 'RO004' end;
    end;
  end loop;

  v_result := jsonb_build_object(
    'created', v_created,
    'updated', v_updated,
    'skipped', v_skipped,
    'categoriesCreated', v_categories_created
  );

  if p_dry_run then
    -- Roll everything back; the message carries the result.
    raise exception '%', v_result::text using errcode = 'RO005';
  end if;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor, 'products.imported', 'product', p_business_id::text, v_result);

  return v_result;
end;
$$;

revoke all on function public.import_products(uuid, uuid, jsonb, boolean, boolean) from public, anon, authenticated;
grant execute on function public.import_products(uuid, uuid, jsonb, boolean, boolean) to service_role;
