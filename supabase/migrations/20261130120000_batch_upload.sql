-- Batch upload + reference lookup, database part (docs/design/batch-upload.md)
-- Sharon 2026-11-30: scope confirmed. Extends what phase 1 already built
-- (product_catalog = shared cache, match_attempts = lookup log,
-- closet_items.catalog_id / match_status / display_image_source) instead of
-- adding parallel tables.
--
-- Who writes what:
--   * label data on the item (style_code, color_code, barcode) and batch_id:
--     the app may insert/update (the user can correct label fields).
--   * match_level and review_status: server only (select for the app, no
--     insert/update grant), like match_status and catalog_id today.
--   * product_catalog stays server only (RLS on, no policies, no grants).
--   * batches: each user sees and changes only their own rows.
-- Duplicates are detected, never blocked (Sharon's rule): the duplicate
-- indexes below are NOT unique.

-- 1. Item's own label data, match level, review status, batch link --------

create table public.batches (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  mode         text not null check (mode in ('tags', 'photos', 'mixed')),
  item_count   integer not null default 0 check (item_count between 0 and 30),
  created_at   timestamptz not null default now(),
  completed_at timestamptz,
  unique (id, user_id)
);

alter table public.closet_items
  add column style_code    text
    check (style_code is null or length(style_code) between 1 and 60),
  add column color_code    text
    check (color_code is null or length(color_code) between 1 and 20),
  add column barcode       text
    check (barcode is null or barcode ~ '^[0-9]{8,14}$'),
  add column match_level   text
    check (match_level is null or match_level in
      ('exact', 'other_colour', 'same_model', 'similar', 'none')),
  add column review_status text
    check (review_status is null or review_status in
      ('searching', 'ready', 'similar', 'choose', 'needs_info',
       'no_picture', 'duplicate', 'accepted')),
  add column batch_id      uuid;

-- An item can only point to a batch of the same user.
alter table public.closet_items
  add constraint closet_items_batch_id_user_id_fkey
  foreign key (batch_id, user_id) references public.batches (id, user_id)
  on delete set null (batch_id);

-- Duplicate lookup (per user, live items only). Not unique on purpose.
create index closet_items_dup_barcode_idx
  on public.closet_items (user_id, barcode)
  where deleted_at is null and barcode is not null;

create index closet_items_dup_ref_idx
  on public.closet_items (user_id, lower(brand), style_code, color_code, size)
  where deleted_at is null and style_code is not null;

create index closet_items_batch_idx
  on public.closet_items (batch_id)
  where batch_id is not null;

-- Column grants: the app may write label fields and the batch link only.
grant insert (style_code, color_code, barcode, batch_id)
  on public.closet_items to authenticated;
grant update (style_code, color_code, barcode)
  on public.closet_items to authenticated;
-- match_level, review_status: no insert/update grant (server only).
-- Reading them is covered by the existing table-level select + owner policy.

-- 2. Batches: owner-only access --------------------------------------------

alter table public.batches enable row level security;

revoke all on public.batches from anon, authenticated;
grant select on public.batches to authenticated;
grant insert (user_id, mode) on public.batches to authenticated;
grant update (item_count, completed_at) on public.batches to authenticated;

create policy batches_select_own on public.batches
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy batches_insert_own on public.batches
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy batches_update_own on public.batches
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create index batches_user_idx on public.batches (user_id, created_at desc);

-- 3. Shared cache: colour code and proof link --------------------------------
-- Labels carry colour codes (Inditex 716, Mango 99), not names, so the cache
-- key moves to the code (name kept for items without a code). The table has
-- 0 rows in DEV on 2026-11-30, so replacing the unique index is safe.

alter table public.product_catalog
  add column color_code text
    check (color_code is null or length(color_code) between 1 and 20),
  add column proof_url  text
    check (proof_url is null or (proof_url ~ '^https://' and length(proof_url) <= 2000));

drop index public.product_catalog_identity;

create unique index product_catalog_identity
  on public.product_catalog (
    lower(brand),
    coalesce(style_code, ''),
    coalesce(color_code, ''),
    coalesce(lower(color_name), '')
  );
