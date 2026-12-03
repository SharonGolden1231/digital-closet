-- Where brand and category came from (docs/design/batch-upload.md; go-live checklist section F)
-- Sharon 2026-11-30: a value is a guess only when no source confirms it.
--   label        = printed on the label
--   product_page = an exact / other colour / same model web match stated it
--   user         = the user chose or corrected it
--   guess        = AI estimate (the app shows "Low confidence: please confirm")
-- Writable by the app like category/brand themselves: today's "Change type"
-- goes through api/items.ts with the user's own token, so a correction must be
-- able to record 'user'. Rows stay owner-only through the existing policies.

alter table public.closet_items
  add column brand_source    text
    check (brand_source is null or brand_source in ('label', 'product_page', 'user', 'guess')),
  add column category_source text
    check (category_source is null or category_source in ('label', 'product_page', 'user', 'guess'));

grant insert (brand_source, category_source) on public.closet_items to authenticated;
grant update (brand_source, category_source) on public.closet_items to authenticated;
