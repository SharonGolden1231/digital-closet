# Design proposal: item sizes, body measurements over time, and fit

Date: 2026-11-25. Status: APPROVED by Sharon 2026-11-25 (decisions below). Phase 1 brief: docs/claude-code-trial/item-size-brief.md.

## Purposes (Sharon)
1. Show and save each item's size and measurements (item card).
2. Track the user's size changes over time.
3. Styling: know how an item fits this user (item vs user's measurements / body shape).
4. Online shopping fit (future): lay the data foundation now.

## The key distinction: four different kinds of "size"
| Kind | Example | Where it comes from | Good for |
|---|---|---|---|
| Label size | "S", "EU 38", "W32 L34" | printed on the tag | display, size history, shopping |
| Intended body | height 165, bust 84 cm | body codes on the tag (165/84A) or the brand's size chart | comparing with the user's body |
| Garment measurements | chest width 104 cm, length 92 cm | brand product page size guide (rarely on the tag) | real fit: ease, oversized vs slim |
| Fit feedback | "tight at the waist" | the user, after wearing | the ground truth the other three are checked against |
A label size alone doesn't say how an item fits: a Zara S and an H&M S are different bodies. Fit needs the intended body or garment measurements, and the user's feedback.

## What exists today
- Items: no size saved at all.
- `body_measurements`: ONE row per user (overwritten on every change), so no history; no height; requires the body-measurements consent; deleted on consent withdrawal and account purge.
- Intro answers include fit issues (waist, hips, chest, length, shoulders, sleeves).

## Proposed data (owner-only, same protections as today)
A. On each closet item (new columns): `size_printed`, `size_system`, `size_equivalents` (list), `size_evidence`, `body_code_raw`, `fit_body` (height/chest/waist/hip cm), `garment_measurements` (later, from lookup), and `size_source` per value (label | brand_chart | user). The user can correct the size on the item card (correction recorded as source "user").
B. Body measurement history: a new dated table (one row per measurement session: height, weight, chest, waist, hips, inseam, shoulders, source). The current values become "the latest entry". Same consent, same deletion rules.
C. Fit feedback (with the outfit feedback feature): per item and date, an area (waist, hips, chest, length, shoulders, sleeves: the same list as onboarding) and a verdict (tight / right / loose).
D. Brand size charts (with the reference lookup): shared reference data, not personal (brand, gender, category, size → body ranges), cached once per brand. This is what makes "Zara S fits you, H&M S won't" and online shopping fit possible.

## Privacy (lawyer)
An item's size plus its intended body reveal the user's body size. Proposal: save and show the label size always (it's a fact about the garment); compare items with the user's body only when the body-measurements consent is granted. Add item sizes and measurement history to the privacy policy. Question for the lawyer: is the existing body-measurements consent wording enough for history and fit comparison?

## Phasing
| Phase | What | When |
|---|---|---|
| 1 | Save label size + body code on items (A without garment measurements); show and correct on the item card; cm/in | before wave 1 |
| 2 | Measurement history + height (B); migrate the current row as the first entry | before wave 1 (needed to "track size changes" from day one) |
| 3 | Brand size charts + garment measurements (D), built with the reference lookup | with the lookup |
| 4 | Fit feedback (C) + fit engine for styling; shopping fit | with outfit feedback / later |

## Decisions (Sharon, 2026-11-25)
Approved: the four kinds of size and the phasing; item size saved and shown always, comparison with the user's body only with the body-measurements consent; measurement history and height before wave 1 (Phase 2); users can correct an item's size (source "user"). Original questions:
1. Approve the four kinds of size and the phasing above?
2. Item size visible without the body-measurements consent; body comparison only with it?
3. Measurement history from wave 1 (Phase 2 before go-live)?
4. Height added to body measurements (needed to use codes like 165/84A)?
5. Users can correct an item's size on the card?

Each phase gets its own brief: database change on dev Supabase first, then api/items.ts, then screens; preview + two-account tests before merging into phase3a-onboarding.
