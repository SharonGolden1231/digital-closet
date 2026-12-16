-- Shared catalog: verified entries only, removal feedback
-- (Sharon 2026-12-15, branch feat/photo-link).
--
--   1. product_catalog.verified_by: how the code was verified on the source
--      page ('barcode' or 'reference'). Only verified rows are written and
--      read from now on; rows from before (verified_by null) are never served.
--   2. product_catalog.removed_count: how many times people removed a picture
--      that came from this row. A row is never deleted automatically; a high
--      count is the sign to check and correct a wrong shared match.
--   3. product_catalog.image_url may not point at our own storage, so the
--      shared table can never carry a person's photo.
--   4. lookup_suggestions.catalog_id: the catalog row a picture came from.
--   5. remove_suggestion counts a removal on that row, once per suggestion.
--
-- product_catalog keeps no user id and stays server only (RLS on, no policy,
-- no grant to anon or authenticated); people see its pictures only as their
-- own suggestions, through /api/items.

-- 1-3. product_catalog -------------------------------------------------------

alter table public.product_catalog
  add column verified_by text check (verified_by in ('barcode', 'reference')),
  add column removed_count integer not null default 0 check (removed_count >= 0),
  add constraint product_catalog_no_own_storage check (
    image_url is null or image_url !~* '\.supabase\.(co|in)/storage/'
  );

revoke all on public.product_catalog from anon, authenticated;

-- 4. lookup_suggestions.catalog_id --------------------------------------------

alter table public.lookup_suggestions
  add column catalog_id uuid references public.product_catalog (id) on delete set null;
create index lookup_suggestions_catalog_idx on public.lookup_suggestions (catalog_id)
  where catalog_id is not null;

-- 5. remove_suggestion: count the removal on the catalog row -------------------

create or replace function public.remove_suggestion(p_suggestion_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_s         public.lookup_suggestions%rowtype;
  v_has_photo boolean;
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;

  select s.* into v_s
  from public.lookup_suggestions s
  join public.closet_items i on i.id = s.item_id and i.user_id = s.user_id
  where s.id = p_suggestion_id
    and s.user_id = v_uid
    and i.user_id = v_uid
    and i.deleted_at is null
  for update of s;
  if not found then
    raise exception 'suggestion_not_found' using errcode = 'P0002';
  end if;

  update public.lookup_suggestions
     set status = 'removed', decided_at = now()
   where id = v_s.id;

  -- A picture from the shared catalog: one count per suggestion (a second
  -- call on an already removed suggestion adds nothing).
  if v_s.kind = 'picture' and v_s.catalog_id is not null and v_s.status <> 'removed' then
    update public.product_catalog
       set removed_count = removed_count + 1
     where id = v_s.catalog_id;
  end if;

  if v_s.kind = 'picture' then
    select exists (
      select 1 from public.item_images m
      where m.item_id = v_s.item_id and m.user_id = v_uid and m.image_type = 'photo'
    ) into v_has_photo;

    update public.closet_items i
       set picture_suggestion_id = null,
           match_status = 'rejected',
           display_image_source = case when v_has_photo then 'user_original' else 'emoji' end,
           emoji = case when v_has_photo then i.emoji else coalesce(i.emoji, '👚') end,
           is_complete = case when v_has_photo then i.is_complete else false end
     where i.id = v_s.item_id
       and i.user_id = v_uid
       and i.picture_suggestion_id = v_s.id;
  end if;
end;
$$;

revoke execute on function public.remove_suggestion(uuid) from public, anon;
grant execute on function public.remove_suggestion(uuid) to authenticated;
