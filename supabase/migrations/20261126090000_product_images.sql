-- Phase 3c (part 2): one main picture per product.
--
-- The picture itself lives in a private Supabase Storage bucket, written only
-- by the backend (which checks and resizes it first). The database keeps just
-- the object's path, and this function is the only way to change it: it
-- re-checks permission, makes sure the path belongs to this business and
-- product, and writes the audit log. It returns the path it replaced so the
-- backend can delete the old file.

alter table public.products
  add column image_path text
    check (image_path is null or (char_length(image_path) <= 200 and image_path like business_id::text || '/%'));

create function public.set_product_image(
  p_actor uuid,
  p_business_id uuid,
  p_product_id uuid,
  p_path text
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text;
begin
  if not private.user_has_permission(p_actor, p_business_id, 'products.manage') then
    raise exception 'You do not have permission to change product pictures' using errcode = 'RO001';
  end if;

  select image_path into v_old from public.products
    where id = p_product_id and business_id = p_business_id
    for update;
  if not found then
    raise exception 'Product not found' using errcode = 'RO002';
  end if;

  -- The file must live under this business and this product.
  if p_path is not null and (
    p_path !~ ('^' || p_business_id::text || '/' || p_product_id::text || '/[A-Za-z0-9_-]{1,64}\.webp$')
  ) then
    raise exception 'That picture path is not valid' using errcode = 'RO004';
  end if;

  update public.products set image_path = p_path
    where id = p_product_id and business_id = p_business_id;

  insert into public.audit_log (business_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (p_business_id, p_actor,
            case when p_path is null then 'product.image_removed' else 'product.image_set' end,
            'product', p_product_id::text, '{}'::jsonb);

  return v_old;
end;
$$;

revoke all on function public.set_product_image(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.set_product_image(uuid, uuid, uuid, text) to service_role;
