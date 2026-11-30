# Batch upload + reference lookup – design

Status: approved by Sharon 2026-11-30 (process and decisions below). Not built.
Inputs: tag lookup hit-rate test 2026-11-29 (17 garments), go-live checklist section F, docs/design/sizes-and-fit.md.

## Principle
The tag replaces the garment photo. In Tags mode the user photographs labels only; a garment photo is asked for only when the tag cannot produce a picture (no match, or no tag at all), and only for that item.

## Modes
- **Tags** (main route): one item card per garment, holding one or more label photos.
- **Photos**: one garment photo per item, for items without a usable tag. AI classification as today; no web lookup unless a brand is visible.
- One batch may mix both. Cap: **30 items per session** (raise after cost per scan is measured).

## 1. Capture loop (Tags mode)
1. Photograph the label. Tap **Next item**.
2. **+ Add another label** before Next item, for garments that split the data (brand at the neck, reference/barcode/colour on an inner care label or the paper price tag). All label photos on one card belong to the same item. This is the only pairing the user handles.
3. Counter: "7 items captured". No waiting: lookups run in the background.

## 2. Instant label check (1–2 s, item still in hand)
| What the photo shows | Message | Options |
|---|---|---|
| Care symbols / composition only | "This side has no product code. Photograph the other side, the paper price tag, or the small label with the barcode." | Retake / + Add another label |
| Blurry or cut off | "Part of the code is unreadable. Retake closer, with more light." | Retake |
| Brand only, no reference | "Found the brand. Is there another label inside with a code?" | + Add another label / That's all there is |
| Not a tag (built) | "This doesn't look like a clothing tag." | Retake |
| No tag on the garment | — | **Switch this item to a photo** (only case where Tags mode asks for a garment photo upfront) |

## 3. Background processing per item
1. **Read the label(s):** brand, reference, colour code, size, size system, barcode, material. Remove the size from the reference (e.g. Inditex 7684/359/427/38 → 7684/359/427; barcode: drop size digits and check digit).
2. **Duplicate check:** key = barcode, or brand + reference + colour + size. Within the batch and against the closet. Photos mode: visual similarity only, marked lower confidence.
3. **Reference lookup** (order below). Results stream into the live strip while the user keeps capturing; a lookup takes about 5–20 s, so a problem item is usually still on the pile.
4. **Cache** every found reference → picture result, so repeat items cost nothing.

### Lookup order
1. Exact reference, any availability (sold / out of stock / removed pages count if the picture is still reachable)
2. Same model, other fabric or wash
3. Same brand, similar item found from the description → shown as "Similar style from [brand]"
4. **No match → "No picture found"**: Take a photo of this item, or Save without a picture (category icon; photo can be added later)
5. Other brand's similar item → hidden information for the styling engine only, never shown as the item (keep or drop: open, see go-live checklist section F)

### Lookup rules
- Item data (brand, reference, colour, size, material) always comes from the label, never from the web picture.
- First search: exact reference with brand. Collect product name and type from every hit.
- Second search: brand + product name + colour, on single-listing pages only (brand site, aggregators such as ModeSens/Lyst, resale such as eBay/Poshmark/Vinted, Pinterest).
- Brand's home market and largest store first, then other regions; never only the user's country.
- Inditex brands: build the product address from the barcode (section + model + fabric, colorId = colour). Page loads or redirects → use it. 410 Gone / 404 → discontinued, go to description search.
- Two links showing the same item: compare features (neckline, sleeves, length, knit/fabric, colour); if identical, the cleanest photo becomes the picture and the link with the reference is kept as proof.
- Two or more different candidates: show all, the user chooses.
- Check every link opens and has a picture before saving it.
- Videos (TikTok, Instagram reels): reference link only, never a picture source.
- Blocked: .ir domains, torob.com. Never get around a site's anti-bot protection.
- Web pictures sit behind a production-off flag until the lawyer approves; the flow must work fully without them.

## 4. Review queue
| Status | Meaning | User action |
|---|---|---|
| ✅ Ready | Exact match (level A/B) | Accept or edit |
| 🟡 Similar | Picture is a similar item (level C/D) | Accept with "Similar style" label, or take a photo |
| 🔵 Choose | 2+ candidate pictures | Pick one, or "None of these" → photo / no picture |
| 🟠 Needs info | Label readable but a field is missing (category, size, colour) | Fill in, or retake the label |
| 📷 No picture found | No match | Take photo, or save without |
| ⚠️ Possible duplicate | Same key as an item in the closet or in this batch | "Same item, don't add" / "I have two, add another" (ask, never block) |
| ⏳ Searching… | Lookup still running | Can accept the label data now; picture fills in later |

- **Accept all ready** in one tap. Everything else waits in the queue; the queue survives leaving the app.
- Same reference in two sizes, or two colours: not a duplicate (size and colour are part of the key).

## 5. Item card
- Picture with match badge: Exact / Other colour / Same model / Similar style / Your photo / No picture. **Change picture** shows the other candidates and Take photo.
- Fields from the label, all editable; the AI's original answer is kept (as with Change type today) for override-rate tracking.
- Evidence: "Found on [site]" link to the source page; proof link kept separately when the picture comes from another page.
- Size and fit: item size, size system, intended body from the existing item-size work (docs/design/sizes-and-fit.md).

## 6. Data needed (for the migration brief)
Per item: reference (without size), colour code, barcode, label photo(s), match level (A exact / B other colour / C same model / D similar / none), picture source URL, proof URL, picture origin (web / user photo / none), review status, AI original values.
Shared: reference → picture cache (brand, reference, colour, picture URL, proof URL, match level, checked at).
Batch: batch id, mode per item, created at, items count, seconds per item.

## 7. Metrics from day one (PostHog, no names)
- Share of items per match level, and share saved without a picture.
- Share of "No picture found" items where the user later took a photo.
- Wrong-label prompts per item (care side, blurry, brand only).
- Seconds per item, lookups per item, cost per item, cache hit rate.
- Duplicate prompts and how often "add another" was chosen.

## Known risks
- Hit rate: the test found an exact picture for 2/17 and a reference-backed one for 7/17. Expect about half of a real wardrobe to end as Similar or No picture found. If no-picture items pile up, the closet looks empty: the main risk to the tag-first concept.
- Brands without a reference on the label (e.g. Alo, Saisei) and old or discontinued items will mostly reach step 3 or 4.
- Legal: web pictures, other brands' photos, brand authenticity-code checks (Certilogo) need the lawyer before go-live.
