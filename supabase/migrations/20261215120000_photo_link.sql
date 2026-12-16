-- Photo link: automatic lookup after Tag Scan, picture suggestions, cost caps
-- (Sharon 2026-12-15, branch feat/photo-link).
--
--   1. app_settings (existing server-only table): web pictures "off" by
--      default; 30 lookups per user per day; 1,000 credits per day overall.
--   2. closet_items.review_status gets 'deferred' (over the per-user cap;
--      retried automatically the next day).
--   3. match_attempts.credits: Firecrawl credits per lookup (on the
--      lookup:result row), so the daily total is one sum.
--   4. lookup_suggestions: what a lookup found for an item (a picture, or a
--      brand) waiting for the person's decision. Server-only table; the app
--      reads it through /api/items.
--   5. closet_items.picture_suggestion_id + the web-picture rule widened: a
--      web picture still needs a user-confirmed match, either a catalog row
--      (as before) or an accepted picture suggestion of the same owner.
--   6. accept_picture_suggestion / remove_suggestion: the only way to accept
--      or remove a suggestion. Each checks inside the function that the caller
--      owns the item.
--   7. lookup_credits_today(): credits used today (UTC), server only.

-- 1. app_settings ------------------------------------------------------------

-- The table exists since 20261116120000_invites_deletion_consent.sql
-- (key text, value jsonb; RLS on, no grants: server only). Three keys added.
insert into public.app_settings (key, value) values
  ('web_images', '"off"'::jsonb),                 -- "off" | "pilot" (profiles.web_image_pilot) | "all"
  ('lookup_user_daily', '30'::jsonb),             -- lookups per user per UTC day
  ('lookup_global_daily_credits', '1000'::jsonb)  -- warning level, all users, per UTC day
on conflict (key) do nothing;

-- Only valid values for these keys.
alter table public.app_settings
  add constraint app_settings_lookup_values check (
    (key <> 'web_images' or value in ('"off"'::jsonb, '"pilot"'::jsonb, '"all"'::jsonb))
    and (key not in ('lookup_user_daily', 'lookup_global_daily_credits')
         or case when jsonb_typeof(value) = 'number'
                 then (value #>> '{}')::numeric >= 0 else false end)
  );

-- 2. review_status: 'deferred' -------------------------------------------------

do $$
declare c text;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.closet_items'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%review_status%'
  loop
    execute format('alter table public.closet_items drop constraint %I', c);
  end loop;
end $$;

alter table public.closet_items
  add constraint closet_items_review_status_check check (
    review_status is null or review_status in
      ('searching', 'ready', 'similar', 'choose', 'needs_info',
       'no_picture', 'duplicate', 'accepted', 'deferred')
  );

-- 3. credits per lookup --------------------------------------------------------

alter table public.match_attempts
  add column credits integer not null default 0
    check (credits between 0 and 1000);
create index match_attempts_created_idx on public.match_attempts (created_at);

-- 4. lookup_suggestions ----------------------------------------------------------

create table public.lookup_suggestions (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null,
  user_id     uuid not null,
  kind        text not null check (kind in ('picture', 'brand')),
  value       text check (value is null or length(value) between 1 and 80),
  image_url   text check (image_url is null or (image_url ~ '^https://' and length(image_url) <= 2000)),
  source_url  text check (source_url is null or (source_url ~ '^https://' and length(source_url) <= 2000)),
  proof_url   text check (proof_url is null or (proof_url ~ '^https://' and length(proof_url) <= 2000)),
  site        text check (site is null or length(site) <= 120),
  -- Only these levels may become the item's picture ('similar' is never stored).
  match_level text check (match_level is null or match_level in ('exact', 'other_colour', 'same_model')),
  status      text not null default 'pending' check (status in ('pending', 'accepted', 'removed')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  unique (id, user_id),
  -- The suggestion's owner is the item's owner. Deleting the item (or the
  -- user, through the item) deletes its suggestions.
  foreign key (item_id, user_id) references public.closet_items (id, user_id) on delete cascade,
  constraint lookup_suggestions_picture_fields check (
    kind <> 'picture'
    or (image_url is not null and source_url is not null and match_level is not null and value is null)
  ),
  constraint lookup_suggestions_brand_fields check (
    kind <> 'brand'
    or (value is not null and image_url is null and match_level is null)
  )
);
create index lookup_suggestions_item_idx on public.lookup_suggestions (item_id);
create index lookup_suggestions_user_idx on public.lookup_suggestions (user_id, status);
alter table public.lookup_suggestions enable row level security;
revoke all on public.lookup_suggestions from anon, authenticated;
-- No policy + no grant: server only. Decisions go through the functions below.

create trigger lookup_suggestions_account_lock
  before insert on public.lookup_suggestions
  for each row execute function public.enforce_account_not_locked();

-- 5. accepted picture on the item ------------------------------------------------

alter table public.closet_items
  add column picture_suggestion_id uuid;
-- Same owner enforced by the key pair. No grant: only the functions write it.
alter table public.closet_items
  add constraint closet_items_picture_suggestion_fkey
  foreign key (picture_suggestion_id, user_id)
  references public.lookup_suggestions (id, user_id)
  on delete set null (picture_suggestion_id);

alter table public.closet_items drop constraint web_catalog_needs_confirmed_match;
alter table public.closet_items
  add constraint web_catalog_needs_confirmed_match check (
    display_image_source <> 'web_catalog'
    or (match_status = 'confirmed'
        and (catalog_id is not null or picture_suggestion_id is not null))
  );

-- 6. accept / remove ------------------------------------------------------------

-- Accepts a picture suggestion as the item's picture. Refused unless the
-- caller owns the item, the suggestion is a picture of an allowed level, and
-- web pictures are on for the caller (app_settings.web_images).
create function public.accept_picture_suggestion(p_suggestion_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_s    public.lookup_suggestions%rowtype;
  v_mode text;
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
    -- Same answer for a wrong id and for someone else's suggestion.
    raise exception 'suggestion_not_found' using errcode = 'P0002';
  end if;

  if v_s.kind <> 'picture' then
    raise exception 'not_a_picture' using errcode = '22023';
  end if;
  if v_s.match_level is null or v_s.match_level not in ('exact', 'other_colour', 'same_model') then
    raise exception 'level_not_allowed' using errcode = '22023';
  end if;

  select a.value #>> '{}' into v_mode from public.app_settings a where a.key = 'web_images';
  if coalesce(v_mode, 'off') = 'off'
     or (v_mode = 'pilot' and not exists (
           select 1 from public.profiles p where p.id = v_uid and p.web_image_pilot)) then
    raise exception 'web_pictures_off' using errcode = '42501';
  end if;

  -- One accepted picture per item: an earlier one goes back to pending.
  update public.lookup_suggestions
     set status = 'pending', decided_at = null
   where item_id = v_s.item_id and kind = 'picture' and status = 'accepted' and id <> v_s.id;

  update public.lookup_suggestions
     set status = 'accepted', decided_at = now()
   where id = v_s.id;

  update public.closet_items
     set display_image_source = 'web_catalog',
         match_status = 'confirmed',
         picture_suggestion_id = v_s.id
   where id = v_s.item_id and user_id = v_uid;
end;
$$;

-- Removes a suggestion (picture or brand). A removed picture that was the
-- item's picture: the item goes back to its own photo, or its emoji.
create function public.remove_suggestion(p_suggestion_id uuid)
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

revoke execute on function public.accept_picture_suggestion(uuid) from public, anon;
revoke execute on function public.remove_suggestion(uuid) from public, anon;
grant execute on function public.accept_picture_suggestion(uuid) to authenticated;
grant execute on function public.remove_suggestion(uuid) to authenticated;

-- 7. credits used today (UTC), for the global warning ----------------------------

create function public.lookup_credits_today()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(m.credits), 0)::bigint
  from public.match_attempts m
  where m.created_at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
$$;
revoke execute on function public.lookup_credits_today() from public, anon, authenticated;
grant execute on function public.lookup_credits_today() to service_role;
