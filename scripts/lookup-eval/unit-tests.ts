// Reference lookup: unit tests, no network (Brief B section 8.2).
// Run from the repo root:  npx tsx scripts/lookup-eval/unit-tests.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDirectUrls, inditexCodes, inditexBrandForUrl, inditexSearchQuery, inditexShopHint, inditexStrictMatch, inditexUrlCode } from "../../api/_lib/lookup/direct-routes.ts";
import { isBlocked, isBrandSite, isLtkPost, isShoppingSite, listingFromUrl, normalizeUrl, pictureNotAllowed } from "../../api/_lib/lookup/blocked.ts";
import { Budget, MAX_CREDITS_PER_ITEM, MAX_MODEL_CALLS_PER_ITEM, LookupTimeout, stepTimeoutMs } from "../../api/_lib/lookup/budget.ts";
import { isDuplicate, validBarcode } from "../../api/_lib/lookup/duplicates.ts";
import { referenceInText, judgeLevel, colourCodesAfterReference, colourScore, isSupplierCode, garmentType, looksPrinted, patternFamily, itemPatternFamily, statedDepartment, differentColour, brandsAgree, brandNamedIn, ltkProductLink } from "../../api/_lib/lookup/extract.ts";
import { sourceChanges, brandSuggestion, changesFor, inditexReadableHits, rnCaFromRaw, chooseChanges, pickDistinct, titleKey, reviewStatusFor, readableHit, orderByColour, labelFromItem, type Candidate, type ItemRow, type LabelData } from "../../api/_lib/lookup/pipeline.ts";
import { normalizeLabelResult } from "../../api/_lib/label-prompt.ts";
import { TIME_BUDGET_MS } from "../../api/_lib/lookup/budget.ts";
import { buildSearch1Query, buildSearch2Query, onlyShortDigitGroups, readPage, searchWeb, type PageRead } from "../../api/_lib/lookup/search.ts";

const label = (over: Partial<LabelData> = {}): LabelData => ({
  brand: "", style_code: "", color_code: "", barcode: "", size: "", model_name: "",
  category: "", sub_category: "", category_source: "guess", colors: [], garment_colour: "", pattern: "", department: "", ...over,
});

// ---------- direct routes from the test barcodes ----------
test("Oysho URL: section digit from the 14-digit barcode", () => {
  assert.deepEqual(
    buildDirectUrls(label({ brand: "OYSHO", style_code: "6280/226", color_code: "200", barcode: "36280226200018" })),
    ["https://www.oysho.com/es/x-l36280226?colorId=200", "https://www.oysho.com/us/x-l36280226?colorId=200"]
  );
});
test("Oysho without a barcode: no route (section digit unknown, never guessed)", () => {
  assert.deepEqual(buildDirectUrls(label({ brand: "Oysho", style_code: "6280/226", color_code: "200" })), []);
});
test("Massimo Dutti URL", () => {
  assert.deepEqual(
    buildDirectUrls(label({ brand: "Massimo Dutti", style_code: "6688/555", color_code: "716", barcode: "06688555716023" })),
    ["https://www.massimodutti.com/es/x-l06688555?colorId=716", "https://www.massimodutti.com/us/x-l06688555?colorId=716"]
  );
});
test("Pull&Bear URLs (both test items)", () => {
  assert.equal(
    buildDirectUrls(label({ brand: "PULL & BEAR", style_code: "7684/359", color_code: "427", barcode: "07684359427386" }))[0],
    "https://www.pullandbear.com/es/x-l07684359?colorId=427"
  );
  assert.equal(
    buildDirectUrls(label({ brand: "Pull&Bear", style_code: "4239/311", color_code: "434", barcode: "04239311434037" }))[0],
    "https://www.pullandbear.com/es/x-l04239311?colorId=434"
  );
});
test("direct route needs the brand printed, and codes that agree", () => {
  assert.deepEqual(buildDirectUrls(label({ style_code: "6688/555", color_code: "716", barcode: "06688555716023" })), []);
  assert.deepEqual(buildDirectUrls(label({ brand: "Massimo Dutti", style_code: "6688/556", barcode: "06688555716023" })), []);
  assert.deepEqual(buildDirectUrls(label({ brand: "Zara", style_code: "6688/555" })), []);
});

// ---------- blocked domains ----------
test("blocked-domain filter", () => {
  for (const u of [
    "https://shop.example.ir/p/1", "https://torob.com/p/abc", "https://www.torob.com/x",
    "https://www.tiktok.com/@a/video/1", "https://youtube.com/watch?v=1", "https://m.youtube.com/watch?v=1",
    "https://www.instagram.com/reel/abc/", "ftp://example.com/a",
  ]) assert.equal(isBlocked(u), true, u);
  for (const u of ["https://www.ebay.co.uk/itm/287641874395", "https://www.instagram.com/p/abc/", "https://iran-shop.com/x"]) {
    assert.equal(isBlocked(u), false, u);
  }
  assert.equal(pictureNotAllowed("https://www.instagram.com/p/abc/"), true);
});

// ---------- budget ----------
test("budget stops at 6 credits (raised from 5 on 2026-12-03)", () => {
  const b = new Budget();
  assert.equal(MAX_CREDITS_PER_ITEM, 6);
  assert.equal(b.canSpendCredits(2), true); b.addCredits(2); // search 1
  assert.equal(b.canSpendCredits(1), true); b.addCredits(1); // read (rule 9)
  assert.equal(b.canSpendCredits(2), true); b.addCredits(2); // search 2
  assert.equal(b.canSpendCredits(1), true); b.addCredits(1); // read
  assert.equal(b.credits, MAX_CREDITS_PER_ITEM);
  assert.equal(b.canSpendCredits(1), false);
  assert.equal(b.capHit, "credits");
});
test("budget stops at 2 model calls", () => {
  const b = new Budget();
  assert.equal(b.canCallModel(), true); b.addModelCall("claude-haiku-5-5", 1000, 100);
  assert.equal(b.canCallModel(), true); b.addModelCall("claude-haiku-5-5", 1000, 100);
  assert.equal(b.modelCalls, MAX_MODEL_CALLS_PER_ITEM);
  assert.equal(b.canCallModel(), false);
  assert.ok(Math.abs(b.costUsd - 2 * (1000 * 0.1e-6 + 100 * 0.5e-6)) < 1e-12);
});
test("paid calls refused by the budget make no request", async () => {
  const b = new Budget();
  b.addCredits(MAX_CREDITS_PER_ITEM);
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async () => { called++; throw new Error("network"); }) as any;
  try {
    assert.equal(await searchWeb('"x"', b), null);
    assert.equal(await readPage("https://example.com", b), null);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(called, 0);
});
test("time budget: 22 s, steps refuse to start after it", () => {
  assert.equal(TIME_BUDGET_MS, 22_000);
  let t = 0;
  const b = new Budget(() => t);
  assert.equal(stepTimeoutMs(b, 9000), 9000);
  t = 17_000;
  assert.equal(stepTimeoutMs(b, 9000), 5000);
  t = 22_000;
  assert.throws(() => stepTimeoutMs(b, 9000), LookupTimeout);
});

// ---------- duplicates ----------
const item = (id: string, o: any = {}) => ({ id, brand: "Pull&Bear", style_code: "4239/311", color_code: "434", size: "M", barcode: null, ...o });
test("same reference, two sizes = not a duplicate", () => {
  assert.equal(isDuplicate(item("a"), item("b", { size: "L" })), false);
});
test("same reference, two colours = not a duplicate", () => {
  assert.equal(isDuplicate(item("a"), item("b", { color_code: "800" })), false);
});
test("same brand (any case) + reference + colour + size = duplicate", () => {
  assert.equal(isDuplicate(item("a"), item("b", { brand: "PULL&BEAR" })), true);
});
test("barcode key: valid barcodes only", () => {
  assert.equal(isDuplicate(item("a", { barcode: "04239311434037", style_code: null }), item("b", { barcode: "04239311434037", style_code: "x" })), true);
  assert.equal(validBarcode("04239311434038"), ""); // bad check digit
  assert.equal(isDuplicate(item("a", { barcode: "04239311434038", style_code: null }), item("b", { barcode: "04239311434038", style_code: null })), false);
});
test("no brand or no style code: reference key not used", () => {
  assert.equal(isDuplicate(item("a", { brand: null }), item("b", { brand: null })), false);
  assert.equal(isDuplicate(item("a"), item("a")), false); // the item itself
});

// ---------- evidence and levels ----------
const page = (markdown: string, url = "https://www.ebay.co.uk/itm/1", title = ""): PageRead => ({
  url, finalUrl: url, statusCode: 200, markdown, title, ogImage: "https://i.example.com/a.jpg", refused: false,
});
const ex = (o: any = {}) => ({
  url: "", single_listing: true, product_name: "", brand: "", category: "", sub_category: "", colour: "", department: "",
  references: [], main_image_url: "https://i.example.com/a.jpg",
  features: { neckline: "", sleeves: "", length: "", fabric: "", colour: "" }, ...o,
});
test("reference matching", () => {
  assert.equal(referenceInText("6688/555", "MPN: 6688 555"), "full");
  assert.equal(referenceInText("6688/555", "Ref. 6688/555/716"), "full");
  assert.equal(referenceInText("6688/555", "MPN 6688"), "model");
  assert.equal(referenceInText("6HYP18 YNPNZ", "Armani 6HYP08 trousers"), null);
  assert.equal(referenceInText("122897", "Article 1228975"), null);
  assert.deepEqual(colourCodesAfterReference("6688/555", "Ref 6688/555/800"), ["800"]);
});
test("related code 6HYP08 is never exact for 6HYP18", () => {
  const j = judgeLevel(label({ brand: "ARMANI EXCHANGE", style_code: "6HYP18 YNPNZ" }), page("A|X Armani Exchange 6HYP08 trousers"),
    ex({ brand: "Armani Exchange", category: "Bottom" }));
  assert.notEqual(j.level, "exact");
});
test("reference with another colour code = other_colour", () => {
  const j = judgeLevel(label({ style_code: "6688/555", color_code: "716" }), page("Ref 6688/555/800"), ex());
  assert.equal(j.level, "other_colour");
});
test("different brand on the page = none", () => {
  const j = judgeLevel(label({ brand: "Reiss", style_code: "122897" }), page("122897 dress"), ex({ brand: "Zara" }));
  assert.equal(j.level, "none");
});

// ---------- source rules ----------
const cand = (o: Partial<Candidate>): Candidate => ({
  url: "https://www.reiss.com/p/1", domain: "reiss.com", kind: "brand", level: "same_model", reason: "", evidence: "model_name", stage: "read",
  name: "Lara Ribbed Midi Dress", brand: "Reiss", category: "Dress", sub_category: "Midi Dress", colour: "", department: "", different_colour: false, image_url: "",
  proof_url: "", features: { neckline: "", sleeves: "", length: "", fabric: "", colour: "" }, ...o,
});
const row = (o: Partial<ItemRow> = {}): ItemRow => ({
  id: "i", user_id: "u", brand: "REISS", brand_source: "label", category: "Top", subcategory: "Sweater",
  category_source: "guess", style_code: "x", color_code: null, barcode: null, size: null, color_names: null,
  raw_model_output: null, display_image_source: "emoji", ...o,
});
test("same_model page replaces a guessed category only with the same garment type (rule 19)", () => {
  // label guessed "Dress" (sub "Dress"), page says Midi Dress → taken
  assert.deepEqual(sourceChanges(row({ category: "Top", subcategory: "Dress" }), cand({})), { category: "Dress", subcategory: "Midi Dress", category_source: "product_page", emoji: "👗" });
  // label "Sweater", page "Midi Dress": other type → label category and source stay
  assert.deepEqual(sourceChanges(row(), cand({})), {});
  // exact / other_colour still replace a guess whatever the type
  assert.deepEqual(sourceChanges(row(), cand({ level: "exact" })), { category: "Dress", subcategory: "Midi Dress", category_source: "product_page", emoji: "👗" });
});
test("similar never changes brand or category", () => {
  assert.deepEqual(sourceChanges(row({ brand: null }), cand({ level: "similar" })), {});
});
test("label category is never replaced", () => {
  assert.deepEqual(sourceChanges(row({ category_source: "label" }), cand({})), {});
  assert.deepEqual(sourceChanges(row({ category_source: "user" }), cand({})), {});
});
test("missing brand filled from an exact page, label brand kept otherwise", () => {
  assert.deepEqual(sourceChanges(row({ brand: null, category_source: "label" }), cand({ level: "exact", brand: "Aritzia" })),
    { brand: "Aritzia", brand_source: "product_page" });
  assert.deepEqual(sourceChanges(row({ category_source: "label" }), cand({ level: "exact", brand: "Babaton" })), {});
});

// ---------- queries and statuses ----------
test("search 1 order: model name, brand + code, code, barcode", () => {
  assert.equal(buildSearch1Query(label({ brand: "Reiss", model_name: "LARA", style_code: "SG 29.2.248.03", garment_colour: "Beige" })), '"Reiss" LARA Beige');
  assert.equal(buildSearch1Query(label({ brand: "Acquaverde", model_name: "CLYDE" })), '"Acquaverde" CLYDE');
  assert.equal(buildSearch1Query(label({ brand: "Aritzia", style_code: "122897" })), "Aritzia 122897"); // brand + code: no quotes
  // lone code, no brand, nothing to narrow it: no search (Sharon 2026-12-12)
  assert.equal(buildSearch1Query(label({ style_code: "122897" })), null);
  assert.equal(buildSearch1Query(label({ style_code: "122897", rn_ca: ["RN 52469"] })), "122897"); // lone code + RN: no quotes
  assert.equal(buildSearch1Query(label({ style_code: "A9032-1206", model_name: "PARKER" })), '"A9032-1206" PARKER');
  assert.equal(buildSearch1Query(label({ brand: "Alo" })), null);
});
test("brand missing: 13-digit barcode first, 14-digit Inditex barcode only within Inditex sites, short digit groups never alone", () => {
  assert.equal(buildSearch1Query(label({ style_code: "122897", barcode: "8445791512981" })), "8445791512981");
  // code + 14-digit Inditex barcode, no brand: MODEL/FABRIC within Inditex sites (Sharon 2026-12-12)
  assert.equal(buildSearch1Query(label({ style_code: "6688/555", barcode: "06688555716023" })), '"6688/555" OR "06688555"');
  assert.equal(buildSearch1Query(label({ barcode: "06688555716023" })), '"6688/555" OR "06688555"');
  // codes disagree: never guess, no search
  assert.equal(buildSearch1Query(label({ style_code: "6688/556", barcode: "06688555716023" })), null);
  assert.equal(buildSearch1Query(label({ style_code: "3 7 312", barcode: "8445791512981" })), "8445791512981");
  assert.equal(buildSearch1Query(label({ style_code: "3 7 312" })), null);
  assert.equal(onlyShortDigitGroups("3 7 312"), true);
  for (const c of ["6688/555", "AM0781", "122897", "A9032-1206"]) assert.equal(onlyShortDigitGroups(c), false, c);
  // brand known: brand + code still comes first
  assert.equal(buildSearch1Query(label({ brand: "Mango", style_code: "122897", barcode: "8445791512981" })), "Mango 122897");
});
test("supplier codes are never search 1", () => {
  for (const c of ["SG 29.2.248.03", "RN 52469", "PO#12345", "CA 12345", "cut 4471"]) assert.equal(isSupplierCode(c), true, c);
  for (const c of ["6280/226", "AM0781", "SGX123", "CAMEL-01", "A9032-1206"]) assert.equal(isSupplierCode(c), false, c);
  assert.equal(buildSearch1Query(label({ brand: "Reiss", style_code: "SG 29.2.248.03" })), null);
  assert.equal(buildSearch1Query(label({ style_code: "RN 52469", barcode: "8445791512981" })), "8445791512981");
});
test("search 2 uses the garment colour", () => {
  assert.equal(buildSearch2Query(label({ brand: "Acquaverde", model_name: "CLYDE" }), {}), '"Acquaverde" CLYDE');
  assert.equal(buildSearch2Query(label({ style_code: "A9032-1206" }), {}), null);
  assert.equal(buildSearch2Query(label({ garment_colour: "Blue" }), { brand: "AGOLDE", productName: "Parker Vintage Short" }), '"AGOLDE" Parker Vintage Short Blue');
  assert.equal(buildSearch2Query(label({ brand: "Vince", sub_category: "Sweater", garment_colour: "Camel" }), {}), '"Vince" Sweater Camel');
});
test("a result is read only if its title/snippet holds the code, barcode or brand", () => {
  const h = (title: string, description = "") => ({ url: "https://x.example/p", title, description });
  const l = label({ style_code: "AM0781" });
  assert.equal(readableHit(l, h("Ohio House committee statement")), false);
  assert.equal(readableHit(l, h("Columbia fleece", "Style AM0781 grey")), true);
  assert.equal(readableHit(label({ brand: "Reiss", model_name: "LARA" }), h("Lara Ribbed Midi Dress | REISS")), true);
  assert.equal(readableHit(label({ barcode: "8445791512981" }), h("jeans", "EAN 8445791512981")), true);
  assert.equal(readableHit(label({ style_code: "122897" }), h("Producer Blazer", ""), ), false);
  assert.equal(readableHit(label({}), h("Babaton blazer"), "Babaton"), true); // brand learned from a matched page
});
test("brand unknown: code + clothing word, or a shopping site; never .gov / .edu", () => {
  const h = (url: string, title: string, description = "") => ({ url, title, description });
  const l = label({ style_code: "AM0781" });
  assert.equal(readableHit(l, h("https://www.ohiohouse.gov/news/1", "House statement", "bill AM0781 jacket")), false);
  assert.equal(readableHit(l, h("https://www.flightaware.com/live/AM0781", "AM0781 flight tracker")), false);
  assert.equal(readableHit(label({ style_code: "6688/555" }), h("https://pizzeria.example.de/", "Pizzeria", "Tel 6688/555")), false);
  assert.equal(readableHit(l, h("https://shop.example.com/p/1", "Columbia AM0781 puffer jacket")), true);
  assert.equal(readableHit(l, h("https://www.ebay.com/itm/1", "AM0781")), true);
  assert.equal(isShoppingSite("https://www.ebay.co.uk/itm/1"), true);
  assert.equal(isShoppingSite("https://poshmark.com/listing/x"), true);
  assert.equal(isShoppingSite("https://www.zillow.com/x"), false);
  for (const u of ["https://www.ohiohouse.gov/x", "https://le.utah.gov/x", "https://www.mit.edu/x", "https://www.gov.uk.example.gov.uk/x", "https://www.ox.ac.uk/x"]) {
    assert.equal(isBlocked(u), true, u);
  }
});

// ---------- rule 1: similar = same type + same colour family, no print on a plain item ----------
test("garment types and print words", () => {
  assert.equal(garmentType("T-Shirt"), "tshirt");
  assert.equal(garmentType("Graphic Shirt"), "shirt");
  assert.equal(garmentType("Button-Down"), "shirt");
  assert.equal(garmentType("Cashmere Weekend V-Neck Sweater"), "sweater");
  assert.equal(garmentType("Shirt Dress"), "dress");
  assert.equal(garmentType("Tailored Trousers"), "trousers");
  assert.equal(garmentType("Pressed Crease Tailored Pants"), "trousers");
  assert.equal(looksPrinted("Pull & Bear Graphic Shirt"), true);
  assert.equal(looksPrinted("Rue Plaid Top"), true);
  assert.equal(looksPrinted("Cashmere V-Neck Sweater"), false);
});
test("similar filters: garment type and pattern family (both ways); colour is not a filter", () => {
  const vince = label({ brand: "Vince", sub_category: "Sweater", category: "Top", garment_colour: "Camel" });
  const vp = page("", "https://www.vince.com/product/x.html", "Cashmere Weekend V-Neck Sweater");
  assert.equal(judgeLevel(vince, vp, ex({ brand: "Vince", product_name: "Cashmere Weekend V-Neck Sweater", sub_category: "Sweater", colour: "Camel" })).level, "similar");
  assert.equal(judgeLevel(vince, vp, ex({ brand: "Vince", product_name: "Cashmere Weekend V-Neck Sweater", sub_category: "Sweater", colour: "Black" })).level, "similar");
  const cardigan = ex({ brand: "Vince", product_name: "Cardigan", sub_category: "Cardigan", colour: "Camel" });
  assert.equal(judgeLevel({ ...vince, category_source: "label" }, vp, cardigan).level, "none"); // printed type rejects
  const fromGuess = judgeLevel(vince, vp, cardigan); // guessed type: kept, flagged (rule 23)
  assert.equal(fromGuess.level, "similar");
  assert.equal(fromGuess.type_differs_from_guess, true);
  assert.equal(judgeLevel(vince, vp, ex({ brand: "Vince", product_name: "Sweater", sub_category: "Sweater", colour: "" })).level, "similar");
  const pb = label({ brand: "Pull&Bear", sub_category: "T-Shirt", category: "Top", garment_colour: "Navy", pattern: "Solid" });
  const pp = page("", "https://poshmark.com/listing/Pull-Bear-Graphic-Shirt-1", "Pull & Bear Graphic Shirt");
  const graphic = ex({ brand: "Pull & Bear", product_name: "Pull & Bear Graphic T-Shirt", sub_category: "T-Shirt", colour: "Navy" });
  assert.equal(judgeLevel(pb, pp, graphic).level, "none");
  assert.equal(judgeLevel({ ...pb, pattern: "Graphic" }, pp, graphic).level, "similar"); // printed item: print allowed
  // plaid item: a plain page is dropped, a plaid page kept, a floral page dropped
  const aeo = label({ brand: "AEO", sub_category: "Button-Down", category: "Top", garment_colour: "Blue", pattern: "Plaid" });
  const ap = page("", "https://www.ae.com/p/1", "");
  assert.equal(judgeLevel(aeo, ap, ex({ brand: "AEO", product_name: "Blue Long Sleeve Button Down Shirt", sub_category: "Shirt", colour: "Blue" })).level, "none");
  assert.equal(judgeLevel(aeo, ap, ex({ brand: "AEO", product_name: "Plaid Flannel Button-Up Shirt", sub_category: "Shirt", colour: "Blue" })).level, "similar");
  assert.equal(judgeLevel(aeo, ap, ex({ brand: "AEO", product_name: "Floral Button Down Shirt", sub_category: "Shirt", colour: "Blue" })).level, "none");
});
test("pattern families", () => {
  assert.equal(patternFamily("Rue Plaid Top"), "checks");
  assert.equal(patternFamily("Breton Striped Tee"), "stripes");
  assert.equal(patternFamily("Cashmere V-Neck Sweater"), "plain");
  assert.equal(patternFamily("Printed Midi Dress"), "printed");
  assert.equal(itemPatternFamily("Solid"), "plain");
  assert.equal(itemPatternFamily(""), "plain");
  assert.equal(itemPatternFamily("Houndstooth"), "checks");
  assert.equal(itemPatternFamily("Color Block"), "printed");
});
test("different colour is flagged, not dropped", () => {
  assert.equal(differentColour("Camel", "Black"), true);
  assert.equal(differentColour("Camel", "Beige"), false); // same family
  assert.equal(differentColour("Camel", ""), false); // unknown: no flag
  assert.equal(differentColour("", "Black"), false);
});
test("department: only from the label; drop only when label and page both state it and differ", () => {
  assert.equal(statedDepartment(["RN", "115455", "WOMAN", "89083"]), "women");
  assert.equal(statedDepartment(["HOMBRE"]), "men");
  assert.equal(statedDepartment(["RN", "52469", "CA", "12345"]), "");
  const mango = label({ brand: "Mango", sub_category: "Tailored Trousers", category: "Bottom", garment_colour: "Navy", department: "women" });
  const mp = page("", "https://shop.mango.com/p/1", "");
  const trousers = (department: string) => ex({ brand: "Mango", product_name: "Tailored Trousers", sub_category: "Trousers", colour: "Navy", department });
  assert.equal(judgeLevel(mango, mp, trousers("men")).level, "none");
  assert.match(judgeLevel(mango, mp, trousers("men")).reason, /department differs/);
  assert.equal(judgeLevel(mango, mp, trousers("women")).level, "similar");
  assert.equal(judgeLevel(mango, mp, trousers("unisex")).level, "similar");
  assert.equal(judgeLevel(mango, mp, trousers("")).level, "similar");
  // no department on the label: a men's page is kept (never inferred from profile or size)
  assert.equal(judgeLevel({ ...mango, department: "" }, mp, trousers("men")).level, "similar");
  // label read: WOMAN in other codes becomes the item's department
  const r = labelFromItem({ ...row(), raw_model_output: { other_codes: [{ label: "WOMAN", value: "89083" }] } });
  assert.equal(r.department, "women");
});

// ---------- rule 4: choose sets the category when all candidates agree ----------
test("choose: same garment type on all candidates replaces a guessed category", () => {
  const a = cand({ name: "Chemise Acquaverde Clyde", category: "Top", sub_category: "Shirt", brand: "Acquaverde" });
  const b = cand({ name: "Clyde Denim Shirt", category: "Top", sub_category: "Denim Shirt", brand: "Acquaverde" });
  const item = row({ brand: "Acquaverde", category: "Bottom", subcategory: "Jeans" });
  // rule 19 (2026-12-03): same_model shirts never replace a "Jeans" guess …
  assert.deepEqual(chooseChanges(item, [a, b]), {});
  // … exact / other_colour pages still do
  assert.deepEqual(chooseChanges(item, [{ ...a, level: "other_colour" }, { ...b, level: "exact" }]), { category: "Top", subcategory: "Shirt", category_source: "product_page", emoji: "👕" });
  assert.deepEqual(chooseChanges(item, [a, cand({ category: "Dress", sub_category: "Shirt Dress" })]), {});
  assert.deepEqual(chooseChanges(item, [a, cand({ category: "Top", sub_category: "T-Shirt" })]), {});
  assert.deepEqual(chooseChanges(row({ category_source: "label" }), [a, b]), {});
  assert.deepEqual(chooseChanges(row({ brand: null, category: "Bottom" }), [a, b]).brand, undefined); // brand never filled from choose
});
test("colour matching", () => {
  assert.equal(colourScore("Beige", "Lara Ribbed Midi Dress in Neutral"), 1);
  assert.equal(colourScore("Navy", "navy knit"), 2);
  assert.equal(colourScore("Beige", "Black dress"), 0);
  assert.equal(colourScore("", "Black dress"), 0);
});
test("same model name, several products: best colour match first", () => {
  const black = cand({ name: "Lara Midi Dress", colour: "Black", url: "https://www.reiss.com/p/black", evidence: "model_name" });
  const neutral = cand({ name: "Lara Midi Dress", colour: "Neutral", url: "https://www.reiss.com/p/neutral", evidence: "model_name" });
  const ordered = orderByColour(label({ garment_colour: "Beige" }), [black, neutral]);
  assert.equal(ordered[0].colour, "Neutral");
  assert.equal(reviewStatusFor("same_model", ordered.length, false, true), "choose");
});
test("label read: garment_colour kept, cleared for not_a_tag; lookup falls back to the first colour", () => {
  assert.equal(normalizeLabelResult({ status: "ok", style_code: "1", garment_colour: "Navy" }).garment_colour, "Navy");
  assert.equal(normalizeLabelResult({ status: "not_a_tag", garment_colour: "Navy" }).garment_colour, "");
  const r = (raw: any, color_names: string[] | null = null) => labelFromItem({ ...row(), raw_model_output: raw, color_names });
  assert.equal(r({ garment_colour: "Navy" }).garment_colour, "Navy");
  assert.equal(r({ classification: { colors: ["Beige"] } }).garment_colour, "Beige");
  assert.equal(r({}, ["Camel"]).garment_colour, "Camel");
});
test("review statuses", () => {
  assert.equal(reviewStatusFor("exact", 1, false, true), "ready");
  assert.equal(reviewStatusFor("same_model", 1, false, true), "similar");
  assert.equal(reviewStatusFor("same_model", 2, false, true), "choose");
  assert.equal(reviewStatusFor("none", 0, false, true), "no_picture");
  assert.equal(reviewStatusFor("exact", 1, true, true), "duplicate");
});

// ---------- single listing, trade data, URLs, aliases, LTK (Sharon 2026-12-01) ----------
import { ALIAS_GROUP_COUNT } from "../../api/_lib/lookup/brand-aliases.ts";

test("single listing from the URL for known sites; null for unknown sites", () => {
  assert.equal(listingFromUrl("https://www.ebay.com/itm/157685428381", ""), true);
  assert.equal(listingFromUrl("https://www.ebay.com/sch/i.html?_nkw=vince", ""), false);
  assert.equal(listingFromUrl("https://poshmark.com/listing/Vince-Sweater-123", ""), true);
  assert.equal(listingFromUrl("https://poshmark.com/closet/someone", ""), false);
  assert.equal(listingFromUrl("https://www.vinted.co.uk/items/123-sweater", ""), true);
  assert.equal(listingFromUrl("https://www.pinterest.com/pin/123/", ""), true);
  assert.equal(listingFromUrl("https://www.pinterest.com/search/pins/?q=x", ""), false);
  assert.equal(listingFromUrl("https://www.lyst.com/clothing/armani-exchange-pressed-crease-tailored-trousers-1/", ""), true);
  assert.equal(listingFromUrl("https://modesens.com/product/vince-sweater-123/", ""), true);
  assert.equal(listingFromUrl("https://www.vince.com/product/cashmere-weekend-v-neck-sweater-224318.html", "Vince"), true);
  assert.equal(listingFromUrl("https://www.vince.com/women-sweaters/", "Vince"), false);
  assert.equal(listingFromUrl("https://www.oysho.com/es/leggings-l31216226?colorId=200", "Oysho"), true);
  assert.equal(listingFromUrl("https://aeo.abfrl.in/p/ae-long-sleeve-button-down-shirt-356157.html", "AEO"), true); // host names the brand
  assert.equal(listingFromUrl("https://smallboutique.example.com/collezione/maglia-cammello", "Vince"), null); // unknown site: page read decides
  assert.equal(listingFromUrl("https://tradedata.pro/trade-database-demo/bangladesh/export-data/company/x/", "Pull&Bear"), false);
});
test("trade-data, customs and registry pages are blocked and never candidates", () => {
  for (const u of [
    "https://tradedata.pro/trade-database-demo/uzbekistan/import-data/company/x/",
    "https://www.importgenius.com/importers/pull-bear",
    "https://www.volza.com/p/sweater/export/",
    "https://example.com/bill-of-lading/123",
    "https://recordsdb.com/x",
  ]) assert.equal(isBlocked(u), true, u);
  const l = label({ brand: "Pull&Bear", style_code: "7684/359" });
  const j = judgeLevel(l, page("Pull & Bear 7684/359 export", "https://tradedata.pro/trade-database-demo/bangladesh/export-data/company/x/"), ex({ single_listing: true }));
  assert.equal(j.level, "none");
});
test("exact needs a single listing: a list page with the reference is not a candidate", () => {
  const l = label({ style_code: "122897", garment_colour: "Camel" });
  assert.equal(judgeLevel(l, page("Style 122897", "https://www.ebay.com/sch/i.html?_nkw=122897"), ex({ colour: "Camel" })).level, "none");
  assert.equal(judgeLevel(l, page("Style 122897", "https://www.ebay.com/itm/1"), ex({ colour: "Camel" })).level, "exact");
  // unknown site: the page read decides
  assert.equal(judgeLevel(l, page("Style 122897", "https://shop.example.com/x"), ex({ single_listing: false, colour: "Camel" })).level, "none");
  assert.equal(judgeLevel(l, page("Style 122897", "https://shop.example.com/x"), ex({ single_listing: true, colour: "Camel" })).level, "exact");
});
test("URLs normalized (tracking dropped) and products read once", () => {
  assert.equal(
    normalizeUrl("https://www.vince.com/product/x.html?srsltid=AY6E96&utm_source=g#top"),
    "https://www.vince.com/product/x.html"
  );
  assert.equal(normalizeUrl("https://www.oysho.com/es/x-l36280226?colorId=200&srsltid=1"), "https://www.oysho.com/es/x-l36280226?colorId=200");
  assert.equal(titleKey("Cashmere Weekend V-Neck Sweater | Vince"), "cashmere weekend v neck sweater");
  assert.equal(titleKey("Vince - Donegal Turtleneck Sweater in Camel"), "donegal turtleneck sweater in camel");
  const hits = [
    { url: "https://www.vince.com/product/a-VR1CAMEL.html?srsltid=1", title: "Cashmere Weekend V-Neck Sweater", description: "" },
    { url: "https://www.vince.com/product/a-VR1CAMEL.html?srsltid=2", title: "Cashmere Weekend V-Neck Sweater", description: "" },
    { url: "https://www.vince.com/product/a-224318.html?srsltid=3", title: "Cashmere Weekend V-Neck Sweater", description: "" },
    { url: "https://www.ebay.com/itm/267445047864", title: "Vince Womens Sz L Moto 100% Cashmere Sweater Camel Tan", description: "" },
  ];
  const picked = pickDistinct(hits, 2, new Set(), new Set());
  assert.deepEqual(picked.map((h) => h.url), ["https://www.vince.com/product/a-VR1CAMEL.html", "https://www.ebay.com/itm/267445047864"]);
  // already read: skipped by URL and by product title
  assert.deepEqual(pickDistinct(hits, 2, new Set(["https://www.ebay.com/itm/267445047864"]), new Set(["cashmere weekend v neck sweater"])), []);
});
test("brand aliases (constant in brand-aliases.ts) for matching only", () => {
  assert.equal(ALIAS_GROUP_COUNT, 3);
  assert.equal(brandsAgree("AEO", "American Eagle Outfitters", "https://www.ebay.com/itm/1"), true);
  assert.equal(brandsAgree("AEO", "American Eagle", "https://www.ebay.com/itm/1"), true);
  assert.equal(brandsAgree("A|X", "Armani Exchange", "https://www.ebay.com/itm/1"), true);
  assert.equal(brandsAgree("Babaton", "Aritzia", "https://www.ebay.com/itm/1"), true);
  assert.equal(brandsAgree("Aritzia", "Babaton", "https://www.ebay.com/itm/1"), true);
  assert.equal(brandsAgree("AEO", "Abercrombie & Fitch", "https://www.ebay.com/itm/1"), false);
  assert.equal(brandsAgree("Armani Exchange", "Max Mara", "https://www.ebay.com/itm/1"), false);
  assert.equal(brandNamedIn("Armani Exchange", "Max Mara wool coat"), false); // short alias "ax" never matches inside words
  assert.equal(brandNamedIn("AEO", "American Eagle Men Blue Shirt"), true);
  assert.equal(isBrandSite("https://www.aritzia.com/us/en/product/x/1.html", "Babaton"), true);
  // the search query is never changed by an alias
  assert.equal(buildSearch1Query(label({ brand: "AEO", style_code: "608107287" })), "AEO 608107287");
});
test("LTK post: never a candidate, never a single listing, never a picture", () => {
  const post = "https://www.shopltk.com/explore/stylebyjane/posts/1a2b3c";
  assert.equal(isLtkPost(post), true);
  assert.equal(isLtkPost("https://www.shopltk.com/explore/stylebyjane"), false);
  assert.equal(listingFromUrl(post, "Vince"), false);
  assert.equal(isBlocked(post), false); // not excluded from search results
  const l = label({ brand: "Vince", sub_category: "Sweater", category: "Top", garment_colour: "Camel", model_name: "WEEKEND" });
  const j = judgeLevel(l, page("Vince Weekend cashmere sweater", post, "Fall outfit"), ex({ brand: "Vince", single_listing: true, product_name: "Vince Weekend V-Neck Sweater" }));
  assert.equal(j.level, "none");
});
test("LTK post: follow the product that matches brand + garment type + colour", () => {
  const l = label({ brand: "Vince", sub_category: "Sweater", category: "Top", garment_colour: "Camel" });
  const md = [
    "![post photo](https://images.shopltk.com/post.jpg)",
    "- [Vince Wool Coat in Camel](https://rstyle.me/coat123)",
    "- [Vince Cashmere V-Neck Sweater in Black](https://www.nordstrom.com/s/vince-sweater-black/1)",
    "- [Vince Cashmere Weekend V-Neck Sweater in Camel](https://www.nordstrom.com/s/vince-weekend-camel/7409474)",
    "- [Madewell Camel Sweater](https://www.madewell.com/p/1)",
  ].join("\n");
  assert.deepEqual(ltkProductLink(l, md), { url: "https://www.nordstrom.com/s/vince-weekend-camel/7409474", text: "Vince Cashmere Weekend V-Neck Sweater in Camel" });
  // nothing matching all three → no follow
  assert.equal(ltkProductLink({ ...l, garment_colour: "Navy" }, md), null);
  assert.equal(ltkProductLink({ ...l, sub_category: "Trousers" }, md), null);
  assert.equal(ltkProductLink({ ...l, brand: "" }, md), null);
  // the post's own photo is never a link to follow
  assert.equal(ltkProductLink(l, "![Vince camel sweater](https://images.shopltk.com/x.jpg)"), null);
});

// ---------- round 2026-12-01 b: retry, ranking up to 3, colour variants, time budget ----------
import { search1Retry } from "../../api/_lib/lookup/search.ts";
import { colourOptions, pickColourVariant } from "../../api/_lib/lookup/extract.ts";
import { rankCandidates, selectCandidates, MAX_CHOICES, runLookup } from "../../api/_lib/lookup/pipeline.ts";
import { BRAND_ALIAS_GROUPS } from "../../api/_lib/lookup/brand-aliases.ts";

test("brand aliases come from the code constant", () => {
  assert.ok(BRAND_ALIAS_GROUPS.some((g) => g.includes("AEO") && g.includes("American Eagle Outfitters")));
});
test("search 1 brand + code with 0 results: one retry with the code alone (unquoted)", () => {
  assert.equal(search1Retry(label({ brand: "Vince", style_code: "V803679902" })), "V803679902");
  assert.equal(search1Retry(label({ style_code: "V803679902" })), null); // already the code alone
  assert.equal(search1Retry(label({ brand: "Reiss", model_name: "LARA", style_code: "1234" })), null); // model-name search
  assert.equal(search1Retry(label({ brand: "Reiss", style_code: "SG 29.2.248.03" })), null); // supplier code
});
test("choose: up to 3, ranked exact → other_colour → same_model → similar, best colour first within a level", () => {
  const l = label({ garment_colour: "Camel" });
  const c = (name: string, level: Candidate["level"], colour: string) =>
    cand({ name, level, colour, url: `https://www.ebay.com/itm/${name.replace(/\W/g, "")}`, kind: "resale" });
  const ranked = rankCandidates(l, [
    c("Sim Black", "similar", "Black"),
    c("Same Black", "same_model", "Black"),
    c("Same Camel", "same_model", "Camel"),
    c("Sim Camel", "similar", "Camel"),
    c("Other Cream", "other_colour", "Cream"),
  ]);
  assert.deepEqual(ranked.map((x) => x.name), ["Other Cream", "Same Camel", "Same Black", "Sim Camel", "Sim Black"]);
  const noExact = selectCandidates(l, [c("Sim Black", "similar", "Black"), c("Same Black", "same_model", "Black"), c("Same Camel", "same_model", "Camel"), c("Sim Camel", "similar", "Camel")], false);
  assert.equal(MAX_CHOICES, 3);
  assert.deepEqual(noExact.chosen.map((x) => x.name), ["Same Camel", "Same Black", "Sim Camel"]);
  assert.match(noExact.reason, /^choose: 3 candidates \(same_model, same_model, similar\)/);
  assert.equal(noExact.comparePool, null);
  // exact + a second strong page → compare pool; the choice if it says "different"
  const ex2 = selectCandidates(l, [c("Exact A", "exact", "Black"), c("Same Camel", "same_model", "Camel"), c("Sim Camel", "similar", "Camel")], false);
  assert.deepEqual(ex2.comparePool?.map((x) => x.name), ["Exact A", "Same Camel"]);
  assert.deepEqual(ex2.chosen.map((x) => x.name), ["Exact A", "Same Camel", "Sim Camel"]);
  // exact alone among the strong pages → that page only
  const ex1 = selectCandidates(l, [c("Exact A", "exact", "Black"), c("Sim Camel", "similar", "Camel")], false);
  assert.deepEqual(ex1.chosen.map((x) => x.name), ["Exact A"]);
  // time up: no compare, the user chooses
  const late = selectCandidates(l, [c("Exact A", "exact", "Black"), c("Same Camel", "same_model", "Camel")], true);
  assert.equal(late.comparePool, null);
  assert.match(late.reason, /^choose: 2 candidates .*time budget used up/);
});
test("brand-site colour variants: closest option picked, else page colour kept + different_colour", () => {
  const md = [
    "Color: camel selected",
    "[Black](https://www.vince.com/product/x-224318.html?dwvar_224318_color=001BLK)",
    "[Cream](https://www.vince.com/product/x-224318.html?dwvar_224318_color=110CRM)",
    "[Camel](/product/x-224318.html?dwvar_224318_color=263CAM)",
    "[Wool Coat](https://www.vince.com/product/coat-1.html)",
    "[Black](https://other.example.com/x?color=black)",
    "![Cream](https://cdn.example.com/cream.jpg)",
  ].join("\n");
  const p = page(md, "https://www.vince.com/product/x-224318.html", "Sweater");
  const opts = colourOptions(p);
  assert.deepEqual(opts.map((o) => o.name), ["Black", "Cream", "Camel"]);
  assert.equal(opts[2].url, "https://www.vince.com/product/x-224318.html?dwvar_224318_color=263CAM");
  const pick = pickColourVariant("Camel", "Black", opts);
  assert.equal(pick.kind, "variant");
  assert.equal(pick.kind === "variant" && pick.option.name, "Camel");
  assert.equal(pickColourVariant("Camel", "Camel", opts).kind, "page_colour");
  assert.equal(pickColourVariant("Green", "Black", opts).kind, "none_close");
  assert.equal(pickColourVariant("Camel", "Black", []).kind, "no_options");
  // Inditex-style colour id in the address
  const inditex = page("[Ecru](https://www.oysho.com/es/x-l31216226?colorId=712)\n[Black](https://www.oysho.com/es/x-l31216226?colorId=800)", "https://www.oysho.com/es/x-l31216226?colorId=800");
  assert.deepEqual(colourOptions(inditex).map((o) => o.url.split("=")[1]), ["712", "800"]);
});

// ---------- runLookup with fake Supabase, Firecrawl, model and clock ----------
function fakeDb(log: { inserts: any[]; updates: any[] }) {
  const builder = (table: string): any => {
    let mode: "list" | "one" | "single" = "list";
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            const data = mode === "single" ? { id: "cat-1" } : mode === "one" ? null : [];
            return (res: any) => res({ data, error: null, count: 0 });
          }
          return (...args: any[]) => {
            if (prop === "maybeSingle") mode = "one";
            if (prop === "single") mode = "single";
            if (prop === "insert") log.inserts.push({ table, rows: args[0] });
            if (prop === "update") log.updates.push({ table, row: args[0] });
            return b;
          };
        },
      }
    );
    return b;
  };
  return { from: builder };
}
const vinceRow = (): ItemRow => ({
  id: "item-1", user_id: "u", brand: "Vince", brand_source: "label", category: "Top", subcategory: "Sweater",
  category_source: "guess", style_code: "V803679902", color_code: null, barcode: null, size: "S", color_names: ["Camel"],
  raw_model_output: { garment_colour: "Camel", classification: { colors: ["Camel"], pattern: "Solid" } }, display_image_source: "emoji",
});
async function fakeRun(opts: {
  results: { url: string; title: string; description: string }[];
  pages: Record<string, { status: number; markdown: string; title: string }>;
  onRead?: (url: string, n: number) => void;
  onModel?: (n: number) => void;
  modelPages?: (urls: string[]) => any[];
  clock: { t: number };
  item?: ItemRow;
}) {
  const log = { inserts: [] as any[], updates: [] as any[] };
  const queries: string[] = [];
  let reads = 0;
  let models = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith("/v2/search")) {
      queries.push(JSON.parse(init.body).query);
      return new Response(JSON.stringify({ success: true, data: { web: opts.results }, creditsUsed: 2 }), { status: 200 });
    }
    if (url.endsWith("/v2/scrape")) {
      const target = JSON.parse(init.body).url;
      reads++;
      opts.onRead?.(target, reads);
      const p = opts.pages[target] ?? { status: 404, markdown: "", title: "" };
      return new Response(
        JSON.stringify({ success: true, creditsUsed: 1, data: { markdown: p.markdown, metadata: { statusCode: p.status, title: p.title, ogImage: `https://img.example.com/${reads}.jpg`, url: target } } }),
        { status: 200 }
      );
    }
    return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } }); // picture link check
  }) as any;
  const client = {
    messages: {
      create: async (params: any) => {
        models++;
        opts.onModel?.(models);
        const urls = [...String(params.messages[0].content).matchAll(/^url: (.+)$/gm)].map((m) => m[1]);
        const text = String(params.system).startsWith("You read the text")
          ? JSON.stringify({ pages: opts.modelPages ? opts.modelPages(urls) : [] })
          : JSON.stringify({ same: false, differences: ["colour"] });
        return { content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 50 } };
      },
    },
  };
  process.env.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "test-key";
  try {
    const out = await runLookup({ admin: fakeDb(log), userDb: fakeDb(log), client, userId: "u", item: opts.item ?? vinceRow(), pilot: true, now: () => opts.clock.t });
    const result = log.inserts.find((i) => i.table === "match_attempts")?.rows.find((r: any) => r.decode_method === "lookup:result");
    return { out, result: result?.candidate, queries, log };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const listing = (n: number, code = "V803679902") => ({
  url: `https://www.ebay.com/itm/10000${n}`,
  title: `Vince ${code} cashmere sweater ${n}`,
  description: `Style ${code} sweater`,
});

test("time budget: runs out after a candidate passed the rules → finish with it, cap_hit time", async () => {
  const clock = { t: 0 };
  const r = await fakeRun({
    clock,
    results: [listing(1), listing(2)],
    pages: { "https://www.ebay.com/itm/100001": { status: 200, markdown: "Vince sweater Style V803679902 camel", title: "Vince sweater" } },
    onRead: (_u, n) => { if (n === 1) clock.t = 23_000; }, // the first page read uses up the time
  });
  assert.equal(r.out.httpStatus, 200);
  // eBay listing + reference, judged without the model: colour not confirmed → other_colour
  assert.equal(r.out.body.match_level, "other_colour");
  assert.equal(r.out.body.review_status, "ready");
  assert.equal(r.out.body.lookup.cap_hit, "time");
  assert.equal(r.result.cap_hit, "time");
  assert.equal(r.result.timed_out, true);
});
test("time budget: runs out with no candidate yet → 202 'searching', cap_hit time logged", async () => {
  const clock = { t: 0 };
  const r = await fakeRun({
    clock,
    results: [listing(1), listing(2)],
    pages: {}, // the first read answers 404
    onRead: (_u, n) => { if (n === 1) clock.t = 23_000; },
  });
  assert.equal(r.out.httpStatus, 202);
  assert.equal(r.out.body.review_status, "searching");
  assert.equal(r.result.cap_hit, "time");
  assert.equal(r.result.timed_out, true);
  assert.equal(r.log.updates.filter((u) => u.table === "closet_items" && u.row.match_level).length, 0); // nothing written to the item
});
test("time budget: runs out before the compare → the user chooses, reason says why", async () => {
  const clock = { t: 0 };
  const md = (n: number) => `Vince sweater ${n} Style V803679902`;
  const r = await fakeRun({
    clock,
    results: [listing(1), listing(2)],
    pages: {
      "https://www.ebay.com/itm/100001": { status: 200, markdown: md(1), title: "Vince sweater 1" },
      "https://www.ebay.com/itm/100002": { status: 200, markdown: md(2), title: "Vince sweater 2" },
    },
    onModel: () => { clock.t = 23_000; }, // the extract call uses up the time
    modelPages: (urls) => urls.map((u, i) => ({ url: u, single_listing: true, product_name: `Vince Sweater ${i + 1}`, brand: "Vince", category: "Top", sub_category: "Sweater", colour: i ? "Cream" : "Black", references: ["V803679902"], composition: "70% wool, 30% cashmere", main_image_url: "" })),
  });
  assert.equal(r.out.httpStatus, 200);
  assert.equal(r.out.body.review_status, "choose");
  assert.equal(r.out.body.candidates.length, 2);
  assert.equal(r.out.body.lookup.cap_hit, "time");
  assert.equal(r.out.body.lookup.model_calls, 1);
  // same reference, colours Cream / Black vs the item's Camel → other_colour (rule 10)
  assert.match(r.result.reason, /^choose: 2 candidates \(other_colour, other_colour\).*time budget used up before the compare/);
  assert.equal(r.out.body.candidates[0].colour, "Cream"); // cream is in the camel family, black is not
  // references and composition on the page are logged per candidate (misses list)
  assert.equal(r.result.candidates[0].page_code, "V803679902");
  assert.equal(r.result.candidates[0].composition, "70% wool, 30% cashmere");
  assert.equal(r.result.considered[0].evidence, "reference");
});
test("choose result reason (no exact): names the candidates, not 'no usable candidate'", async () => {
  const clock = { t: 0 };
  const r = await fakeRun({
    clock,
    results: [listing(1), listing(2)],
    pages: {
      "https://www.ebay.com/itm/100001": { status: 200, markdown: "Vince cashmere sweater", title: "Vince sweater 1" },
      "https://www.ebay.com/itm/100002": { status: 200, markdown: "Vince cashmere sweater", title: "Vince sweater 2" },
    },
    modelPages: (urls) => urls.map((u, i) => ({ url: u, single_listing: true, product_name: `Vince Cashmere Sweater ${i ? "Camel" : "Black"}`, brand: "Vince", category: "Top", sub_category: "Sweater", colour: i ? "Camel" : "Black", references: [], main_image_url: "" })),
  });
  assert.equal(r.out.body.review_status, "choose");
  assert.equal(r.result.cap_hit, "credits"); // search 2 did not fit
  assert.match(r.result.reason, /^choose: 2 candidates \(similar, similar\)/);
  assert.equal(r.out.body.candidates[0].colour, "Camel"); // best colour first
});
test("search 1 brand + code: 0 results → one retry with the code alone", async () => {
  const clock = { t: 0 };
  const r = await fakeRun({ clock, results: [], pages: {} });
  assert.deepEqual(r.queries.slice(0, 2), ["Vince V803679902", "V803679902"]);
});

// ---------- round 2026-12-03: (9) brand-site same-type read, (10) exact needs the colour ----------
import { sameColourName } from "../../api/_lib/lookup/extract.ts";
import { brandSiteSameType } from "../../api/_lib/lookup/pipeline.ts";

test("exact needs a colour match: colour code, or else the same colour name", () => {
  const eb = "https://www.ebay.com/itm/1";
  const vince = label({ brand: "Vince", style_code: "V803679902", garment_colour: "Camel" });
  assert.equal(judgeLevel(vince, page("Vince V803679902 sweater", eb), ex({ brand: "Vince", colour: "Camel" })).level, "exact");
  assert.equal(judgeLevel(vince, page("Vince V803679902 sweater", eb), ex({ brand: "Vince", colour: "Camel Tan" })).level, "exact");
  const cream = judgeLevel(vince, page("Vince V803679902 sweater", eb), ex({ brand: "Vince", colour: "Cream" }));
  assert.equal(cream.level, "other_colour"); // same family, different name
  assert.match(cream.reason, /other colour \(Cream vs Camel\)/);
  assert.equal(judgeLevel(vince, page("Vince V803679902 sweater", eb), ex({ brand: "Vince", colour: "" })).level, "other_colour"); // not confirmed
  assert.equal(judgeLevel(vince, page("Vince V803679902 sweater", eb), null).level, "other_colour");
  // colour code decides when the page shows one after the reference
  const md = label({ style_code: "6688/555", color_code: "716", garment_colour: "Navy" });
  assert.equal(judgeLevel(md, page("Ref 6688/555/716"), ex({ colour: "Blue" })).level, "exact");
  assert.equal(judgeLevel(md, page("Ref 6688/555/800"), ex({ colour: "Navy" })).level, "other_colour");
  // a barcode is still exact (it encodes colour and size)
  assert.equal(judgeLevel(label({ barcode: "8445791512981" }), page("EAN 8445791512981"), ex()).level, "exact");
  assert.equal(sameColourName("Camel", "camel"), true);
  assert.equal(sameColourName("Camel", "Cream"), false);
  assert.equal(sameColourName("Heather Oat", "Heather Oat"), true);
  assert.equal(sameColourName("", "Camel"), false);
});
test("search 1 without the code: brand-site listing with the same garment type is readable", () => {
  const l = label({ brand: "Vince", sub_category: "Sweater", style_code: "V803679902" });
  const h = (url: string, title: string) => ({ url, title, description: "" });
  assert.equal(brandSiteSameType(l, h("https://www.vince.com/product/wool-and-cashmere-textured-turtleneck-sweater-V872079902.html", "Wool and Cashmere Textured Turtleneck Sweater | Vince")), true);
  assert.equal(brandSiteSameType(l, h("https://www.vince.com/product/double-face-workwear-shirt-M90434006A.html", "Double Face Workwear Shirt | Vince")), false); // other type
  assert.equal(brandSiteSameType(l, h("https://www.vince.com/women-sweaters/", "Women's Sweaters | Vince")), false); // category page
  assert.equal(brandSiteSameType(l, h("https://www.ebay.com/itm/1", "Vince sweater")), false); // not the brand's site
  assert.equal(brandSiteSameType({ ...l, sub_category: "" }, h("https://www.vince.com/product/x-sweater-1.html", "Sweater")), false); // type unknown
});
test("runLookup: no result names the code → the brand-site same-type listing is read before search 2", async () => {
  const clock = { t: 0 };
  const turtle = "https://www.vince.com/product/wool-and-cashmere-textured-turtleneck-sweater-V872079902.html";
  const r = await fakeRun({
    clock,
    results: [
      { url: "https://www.vince.com/product/double-face-workwear-shirt-M90434006A.html", title: "Double Face Workwear Shirt | Vince", description: "" },
      // as in the real search: neither title nor snippet names the brand
      { url: turtle + "?srsltid=abc", title: "Wool and Cashmere Textured Turtleneck Sweater", description: "An elevated essential ... # V872079902" },
      { url: "https://en.wikipedia.org/wiki/Vince_(brand)", title: "Vince (brand)", description: "" },
    ],
    pages: { [turtle]: { status: 200, markdown: "Wool and Cashmere Textured Turtleneck Sweater. Color: camel", title: "Textured Turtleneck Sweater | Vince" } },
    modelPages: (urls) => urls.map((u) => ({ url: u, single_listing: true, product_name: "Wool and Cashmere Textured Turtleneck Sweater", brand: "Vince", category: "Top", sub_category: "Turtleneck Sweater", colour: "Camel", references: [], main_image_url: "" })),
  });
  const reads = r.log.inserts.find((i) => i.table === "match_attempts").rows.filter((x: any) => x.decode_method === "lookup:read" && x.search_query);
  assert.equal(reads[0].search_query, turtle); // read first, tracking dropped
  assert.equal(r.out.body.match_level, "similar");
  assert.equal(r.out.body.candidates[0].source_url, turtle);
  assert.equal(r.queries.length, 2); // with 6 credits search 2 still runs after the rule-9 read
  assert.equal(r.out.body.lookup.credits_used, 6);
});

// ---------- misses list (scripts/lookup-eval/misses-lib.ts), synthetic log rows, no database ----------
import { MISS_HEADER, csvLine, missLevel, missRecord } from "./misses-lib.ts";

test("misses list: new fields fill page_code, name_match and compositions; renumbered stays empty", () => {
  const row = {
    created_at: "2026-12-03T10:00:00Z",
    item_id: "item-1",
    brand: "Vince",
    user_id: "must-not-appear",
    decoded_fields: { brand: "Vince", style_code: "V803679902", barcode: "", sub_category: "Sweater", garment_colour: "Camel", composition: "70% wool, 30% cashmere" },
    candidate: {
      level: "similar",
      review_status: "choose",
      url: null,
      candidates: [
        { url: "https://www.vince.com/product/t-V872079902.html", name: "Wool and Cashmere Textured Turtleneck Sweater", level: "similar", evidence: "type", page_code: "V872079902", composition: "70% Wool, 30% cashmere" },
        { url: "https://www.vince.com/product/v-VR74978133CAMEL.html", name: "Cashmere Weekend V-Neck Sweater", level: "similar", evidence: "type", page_code: "VR74978133CAMEL", composition: "100% Cashmere" },
      ],
      considered: [
        // a page that shows OUR code under the same product name (renumbered sign)
        { url: "https://www.ebay.com/itm/1", name: "Wool and Cashmere Textured Turtleneck Sweater", level: "none", evidence: "none", page_code: "V803679902", composition: "" },
      ],
    },
  };
  assert.equal(missLevel(row), "choose (similar)");
  const r = missRecord(row, missLevel(row)!);
  assert.equal(r.our_best_url, "https://www.vince.com/product/t-V872079902.html");
  assert.equal(r.page_code, "V872079902");
  assert.equal(r.name_match, "yes");
  assert.equal(r.composition_label, "70% wool, 30% cashmere");
  assert.equal(r.composition_page, "70% Wool, 30% cashmere");
  assert.equal(r.renumbered, "");
  assert.equal(r.google_found, "");
  const line = csvLine(r);
  assert.equal(line.split(",").length >= MISS_HEADER.length, true);
  assert.doesNotMatch(line, /must-not-appear/); // never a user id
  // no page with our code under that name → "no"
  const other = structuredClone(row);
  other.candidate.considered[0].name = "Something Else";
  assert.equal(missRecord(other, "similar").name_match, "no");
  // label composition from the item's label read when the log has none
  const noComp = structuredClone(row);
  delete (noComp.decoded_fields as any).composition;
  assert.equal(missRecord(noComp, "similar", "100% cotton").composition_label, "100% cotton");
});
test("misses list: an old row without the new fields leaves those columns empty", () => {
  const old = {
    created_at: "2026-12-01T10:00:00Z",
    item_id: "item-2",
    brand: "Vince",
    decoded_fields: { style_code: "V803679902", sub_category: "Sweater", garment_colour: "Camel" },
    candidate: {
      level: "similar",
      review_status: "similar",
      url: "https://www.vince.com/product/x.html",
      candidates: [{ url: "https://www.vince.com/product/x.html", name: "Cashmere Weekend V-Neck Sweater", level: "similar", evidence: "type" }],
      considered: [{ url: "https://www.vince.com/product/x.html", name: "Cashmere Weekend V-Neck Sweater", level: "similar" }],
    },
  };
  const r = missRecord(old, missLevel(old)!);
  assert.equal(r.our_level, "similar");
  assert.equal(r.our_best_url, "https://www.vince.com/product/x.html");
  for (const k of ["page_code", "name_match", "composition_label", "composition_page", "renumbered"] as const) assert.equal(r[k], "", k);
  // bare rows never crash; not-a-miss and timed-out rows are skipped
  assert.doesNotThrow(() => csvLine(missRecord({ candidate: { level: "none" } }, "none")));
  assert.doesNotThrow(() => csvLine(missRecord({}, "none")));
  assert.equal(missLevel({ candidate: { level: "exact", review_status: "ready" } }), null);
  assert.equal(missLevel({ candidate: { level: null, timed_out: true } }), null);
});

// ---------- round 2026-12-03 (18) cut-off replies, (19) name match needs the garment type, (20) provider failures ----------
import { EXTRACT_MAX_TOKENS, readExtractReply, sameGarmentType } from "../../api/_lib/lookup/extract.ts";
import { isProviderError } from "../../api/_lib/lookup/search.ts";

test("(18) page-facts reply: max_tokens 3000; cut off or unparseable = extract_failed, never used", () => {
  assert.equal(EXTRACT_MAX_TOKENS, 3000);
  const reply = (text: string, stop = "end_turn") => ({ content: [{ type: "text", text }], stop_reason: stop });
  const good = JSON.stringify({ pages: [{ url: "a" }, { url: "b" }] });
  assert.deepEqual(readExtractReply(reply(good), 2).failed, "");
  assert.equal(readExtractReply(reply(good, "max_tokens"), 2).failed, "max_tokens"); // even if the JSON closes
  assert.equal(readExtractReply(reply('{"pages":[{"url":"a"},{"url":'), 2).failed, "unparseable");
  assert.equal(readExtractReply(reply(JSON.stringify({ pages: [{ url: "a" }] })), 2).failed, "missing_pages");
  assert.equal(readExtractReply(reply("no json here"), 1).failed, "unparseable");
});
test("(18) runLookup: a cut-off reply makes no downgraded candidate and logs extract_failed", async () => {
  const clock = { t: 0 };
  const eb = "https://www.ebay.com/itm/100001";
  const realFetch = globalThis.fetch;
  let maxTokens = 0;
  const r = await (async () => {
    const log = { inserts: [] as any[], updates: [] as any[] };
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith("/v2/search")) return new Response(JSON.stringify({ success: true, data: { web: [listing(1)] }, creditsUsed: 2 }), { status: 200 });
      if (url.endsWith("/v2/scrape")) {
        const target = JSON.parse(init.body).url;
        const md = target === eb ? "Vince sweater Style V803679902 camel" : "";
        return new Response(JSON.stringify({ success: true, creditsUsed: 1, data: { markdown: md, metadata: { statusCode: md ? 200 : 404, title: "Vince sweater", ogImage: "https://img.example.com/1.jpg", url: target } } }), { status: 200 });
      }
      return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
    }) as any;
    const client = {
      messages: {
        create: async (params: any) => {
          maxTokens = params.max_tokens;
          // cut off mid-reply
          return { content: [{ type: "text", text: '{"pages":[{"url":"' + eb + '","single_listing":true,"colour":"Cam' }], stop_reason: "max_tokens", usage: { input_tokens: 2000, output_tokens: 3000 } };
        },
      },
    };
    process.env.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "test-key";
    try {
      const out = await runLookup({ admin: fakeDb(log), userDb: fakeDb(log), client, userId: "u", item: vinceRow(), pilot: true, now: () => clock.t });
      const rows = log.inserts.find((i) => i.table === "match_attempts").rows;
      return { out, rows, result: rows.find((x: any) => x.decode_method === "lookup:result").candidate };
    } finally {
      globalThis.fetch = realFetch;
    }
  })();
  assert.equal(maxTokens, 3000);
  const failed = r.rows.filter((x: any) => x.decode_method === "lookup:extract_failed");
  assert.equal(failed.length >= 1, true);
  assert.equal(failed[0].candidate.why, "max_tokens");
  assert.deepEqual(failed[0].candidate.urls, [eb]);
  // without the cut-off reply the eBay page would be judged "other_colour, colour
  // not confirmed": no such downgraded candidate is made
  assert.equal(r.out.body.candidates.length, 0);
  assert.equal(r.result.considered.some((c: any) => c.url === eb), false);
  assert.equal(r.result.extract_failed >= 1, true);
  assert.equal(r.result.model_output_tokens >= 3000, true); // tokens logged for the cost check
});

test("(19) model-name match: same_model only with the same garment type", () => {
  // type printed on the label (rule 23: only then can the type reject a page)
  const reiss = label({ brand: "Reiss", model_name: "LARA", category: "Dress", sub_category: "Midi Dress", category_source: "label", garment_colour: "Neutral" });
  const eb = "https://www.ebay.com/itm/1";
  // a "Lara" shirt (Breuninger-like) is not the Lara dress
  const shirt = judgeLevel(reiss, page("Reiss Lara Shirt", eb, "Reiss Lara Shirt"), ex({ brand: "Reiss", product_name: "Lara Shirt", category: "Top", sub_category: "Shirt" }));
  assert.equal(shirt.level, "none");
  assert.match(shirt.reason, /garment type differs/);
  // the Lara dress is
  const dress = judgeLevel(reiss, page("Reiss Lara Dress", eb, "Reiss Lara Dress"), ex({ brand: "Reiss", product_name: "Lara Ribbed Midi Dress", category: "Dress", sub_category: "Midi Dress" }));
  assert.equal(dress.level, "same_model");
  // page type unknown → not a match
  assert.equal(judgeLevel(reiss, page("Reiss Lara", eb, "Reiss Lara"), ex({ brand: "Reiss", product_name: "Lara" })).level, "none");
  // no type word on the label: the app category decides
  assert.equal(sameGarmentType("", "Dress", "", "Dress"), true);
  assert.equal(sameGarmentType("", "Dress", "", "Top"), false);
  assert.equal(sameGarmentType("Shirt Dress", "Dress", "Midi Dress", "Dress"), true);
  assert.equal(sameGarmentType("Midi Dress", "Dress", "Shirt", "Top"), false);
});

test("(20) provider failures: 5xx / 408 / 400 / no answer; 404 and 403 are not", () => {
  for (const s of [0, 400, 408, 500, 502, 503]) assert.equal(isProviderError(s), true, String(s));
  for (const s of [200, 401, 403, 404, 410, 429]) assert.equal(isProviderError(s), false, String(s));
});
test("(20) readPage: one retry after 1 s on a provider error, only if the time budget allows", async () => {
  const realFetch = globalThis.fetch;
  process.env.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "test-key";
  const answers: Response[] = [];
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return answers.shift()!; }) as any;
  const fail = () => new Response(JSON.stringify({ success: false, code: "SCRAPE_ALL_ENGINES_FAILED" }), { status: 500 });
  const ok = () => new Response(JSON.stringify({ success: true, creditsUsed: 1, data: { markdown: "hello", metadata: { statusCode: 200, title: "t", url: "https://x.com/p" } } }), { status: 200 });
  try {
    // 500 then 200: retried once, page read, error recorded as recovered
    answers.push(fail(), ok());
    let b = new Budget();
    let t0 = Date.now();
    let r = await readPage("https://x.com/p", b);
    assert.equal(calls, 2);
    assert.equal(Date.now() - t0 >= 950, true); // waited ~1 s
    assert.equal(r!.value.statusCode, 200);
    assert.deepEqual({ ...r!.value.providerError, retryStatus: undefined }, { status: 500, code: "SCRAPE_ALL_ENGINES_FAILED", retried: true, retryStatus: undefined, recovered: true });
    // 408 twice: retried once, then given up (caller moves on)
    calls = 0;
    answers.push(new Response("{}", { status: 408 }), new Response("{}", { status: 408 }));
    r = await readPage("https://x.com/p", new Budget());
    assert.equal(calls, 2);
    assert.equal(r!.value.statusCode, 0);
    assert.equal(r!.value.providerError!.recovered, false);
    // 400 with too little time left: no retry
    calls = 0;
    const clock = { t: 0 };
    b = new Budget(() => clock.t);
    clock.t = 19_000; // 3 s left
    answers.push(new Response(JSON.stringify({ code: "BAD_REQUEST" }), { status: 400 }));
    r = await readPage("https://x.com/p", b);
    assert.equal(calls, 1);
    assert.equal(r!.value.providerError!.retried, false);
    // 404 from Firecrawl itself is not a provider error: no retry
    calls = 0;
    answers.push(new Response("{}", { status: 404 }));
    r = await readPage("https://x.com/p", new Budget());
    assert.equal(calls, 1);
    assert.equal(r!.value.providerError, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});
test("(20) runLookup: an unrecovered provider error is logged as provider_error and the next result is read", async () => {
  const clock = { t: 0 };
  const failing = "https://www.ebay.com/itm/100001";
  const r = await fakeRunWithStatus(clock, failing);
  const pe = r.rows.filter((x: any) => x.decode_method === "lookup:provider_error");
  assert.equal(pe.length, 1);
  assert.equal(pe[0].candidate.status, 500);
  assert.equal(pe[0].candidate.retried, true);
  assert.equal(pe[0].candidate.recovered, false);
  assert.equal(r.result.provider_error_unrecovered, 1);
  // moved on to the second result
  assert.equal(r.reads.includes("https://www.ebay.com/itm/100002"), true);
});
async function fakeRunWithStatus(clock: { t: number }, failing: string) {
  const log = { inserts: [] as any[], updates: [] as any[] };
  const reads: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith("/v2/search")) return new Response(JSON.stringify({ success: true, data: { web: [listing(1), listing(2)] }, creditsUsed: 2 }), { status: 200 });
    if (url.endsWith("/v2/scrape")) {
      const target = JSON.parse(init.body).url;
      reads.push(target);
      if (target === failing) return new Response(JSON.stringify({ success: false, code: "SCRAPE_ALL_ENGINES_FAILED" }), { status: 500 });
      return new Response(JSON.stringify({ success: true, creditsUsed: 1, data: { markdown: "Vince sweater Style V803679902", metadata: { statusCode: 200, title: "Vince sweater", ogImage: "https://img.example.com/2.jpg", url: target } } }), { status: 200 });
    }
    return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
  }) as any;
  const client = { messages: { create: async () => ({ content: [{ type: "text", text: JSON.stringify({ pages: [{ single_listing: true, product_name: "Vince Sweater", brand: "Vince", category: "Top", sub_category: "Sweater", colour: "Camel" }] }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 50 } }) } };
  process.env.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "test-key";
  try {
    await runLookup({ admin: fakeDb(log), userDb: fakeDb(log), client, userId: "u", item: vinceRow(), pilot: true, now: () => clock.t });
    const rows = log.inserts.find((i) => i.table === "match_attempts").rows;
    return { rows, reads, result: rows.find((x: any) => x.decode_method === "lookup:result").candidate };
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---------- round 2026-12-03 (23) guessed type never rejects, (25) failed reads not billed, (26) effort low ----------
import { EXTRACT_SCHEMA, extractPages, typeIsFirm, typeDiffersFromGuess } from "../../api/_lib/lookup/extract.ts";

test("(23) guessed label type: a page of another type keeps its level, flagged type_differs_from_guess", () => {
  const eb = "https://www.ebay.com/itm/1";
  const shirtPage = () => page("Reiss Lara Shirt", eb, "Reiss Lara Shirt");
  const shirtEx = ex({ brand: "Reiss", product_name: "Lara Shirt", category: "Top", sub_category: "Shirt" });
  // label read guessed "Sweater" (3965): Lara shirt and Lara dress both stay same_model, flagged
  const guess = label({ brand: "Reiss", model_name: "LARA", category: "Top", sub_category: "Sweater", category_source: "guess" });
  const j = judgeLevel(guess, shirtPage(), shirtEx);
  assert.equal(j.level, "same_model");
  assert.equal(j.type_differs_from_guess, true);
  assert.match(j.reason, /type differs from the guessed type \(Sweater vs Shirt\)/);
  // same type as the guess → no flag
  const sweater = judgeLevel(guess, page("Reiss Lara Sweater", eb, "Reiss Lara Sweater"), ex({ brand: "Reiss", product_name: "Lara Sweater", category: "Top", sub_category: "Sweater" }));
  assert.equal(sweater.level, "same_model");
  assert.equal(!!sweater.type_differs_from_guess, false);
  // user-confirmed type rejects like a printed one
  const user = label({ ...guess, category_source: "user" });
  assert.equal(typeIsFirm(user), true);
  assert.equal(judgeLevel(user, shirtPage(), shirtEx).level, "none");
  // similar: a guessed type no longer rejects a same-brand page of another known type …
  const acq = label({ brand: "Acquaverde", category: "Bottom", sub_category: "Jeans", category_source: "guess", pattern: "Solid" });
  const shirt = judgeLevel(acq, page("Acquaverde denim shirt", "https://www.ebay.com/itm/2", "Acquaverde Denim Shirt"), ex({ brand: "Acquaverde", product_name: "Denim Shirt", category: "Top", sub_category: "Denim Shirt" }));
  assert.equal(shirt.level, "similar");
  assert.equal(shirt.type_differs_from_guess, true);
  // … but a page with no type at all is still not similar
  assert.equal(judgeLevel(acq, page("Acquaverde item", "https://www.ebay.com/itm/3", "Acquaverde"), ex({ brand: "Acquaverde", product_name: "Acquaverde item" })).level, "none");
  // exact by reference with another type than the guess: still exact, flagged
  const md = label({ style_code: "6688/555", color_code: "716", category: "Top", sub_category: "Sweater", category_source: "guess" });
  const exact = judgeLevel(md, page("Ref 6688/555/716 dress"), ex({ category: "Dress", sub_category: "Midi Dress", product_name: "Midi Dress" }));
  assert.equal(exact.level, "exact");
  assert.equal(exact.type_differs_from_guess, true);
  assert.equal(typeDiffersFromGuess(md, null, ""), false);
});
test("(23) flagged candidate: review status choose, category and source never overwritten", () => {
  assert.equal(reviewStatusFor("same_model", 1, false, true, true), "choose");
  assert.equal(reviewStatusFor("exact", 1, false, true, true), "choose");
  assert.equal(reviewStatusFor("exact", 1, false, true, false), "ready");
  assert.equal(reviewStatusFor("none", 0, false, true, true), "no_picture");
  const flagged = cand({ level: "exact", type_differs_from_guess: true });
  assert.deepEqual(sourceChanges(row(), flagged), {}); // a guessed "Sweater" stays, source stays "guess"
  assert.deepEqual(sourceChanges(row({ brand: null }), { ...flagged, brand: "Reiss" }), { brand: "Reiss", brand_source: "product_page" }); // brand may still be filled
  assert.deepEqual(chooseChanges(row(), [flagged, cand({ level: "exact" })]), {});
});
test("(23) runLookup: a guessed type with a page of another type → choose, item category kept", async () => {
  const clock = { t: 0 };
  const r = await fakeRun({
    clock,
    results: [listing(1)],
    pages: { "https://www.ebay.com/itm/100001": { status: 200, markdown: "Vince cardigan Style V803679902 camel", title: "Vince cardigan" } },
    // the item's guess is "Sweater"; the page says Cardigan
    modelPages: (urls) => urls.map((u) => ({ url: u, single_listing: true, product_name: "Vince Cashmere Cardigan", brand: "Vince", category: "Top", sub_category: "Cardigan", colour: "Camel", references: ["V803679902"] })),
  });
  assert.equal(r.out.body.match_level, "exact");
  assert.equal(r.out.body.review_status, "choose");
  assert.equal(r.out.body.candidates[0].type_differs_from_guess, true);
  assert.deepEqual(r.out.body.changes, {});
  const upd = r.log.updates.find((u) => u.table === "closet_items" && u.row.match_level);
  assert.equal(upd.row.category, undefined);
  assert.equal(upd.row.category_source, undefined);
  assert.equal(upd.row.catalog_id, undefined); // not cached until the user accepts it
});

test("(25) a provider-failed read (no document) is not counted toward the cap, so the retry fits", async () => {
  const realFetch = globalThis.fetch;
  process.env.FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY || "test-key";
  const answers: Response[] = [];
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return answers.shift()!; }) as any;
  const ok = () => new Response(JSON.stringify({ success: true, creditsUsed: 1, data: { markdown: "hello", metadata: { statusCode: 200, title: "t", url: "https://x.com/p" } } }), { status: 200 });
  try {
    // 5 of 6 credits used: before, a failed read would have used the 6th and blocked the retry
    const b = new Budget();
    b.addCredits(5);
    answers.push(new Response(JSON.stringify({ success: false, code: "SCRAPE_ALL_ENGINES_FAILED" }), { status: 500 }), ok());
    const r = await readPage("https://x.com/p", b);
    assert.equal(calls, 2);
    assert.equal(r!.value.statusCode, 200);
    assert.equal(r!.credits, 1);
    assert.equal(b.credits, 6);
    // a 408 / 400 without creditsUsed: 0 credits; one that reports creditsUsed: counted
    const b2 = new Budget();
    const clock = { t: 0 };
    const b3 = new Budget(() => clock.t);
    clock.t = 19_000; // no time for a retry
    answers.push(new Response(JSON.stringify({ code: "SCRAPE_TIMEOUT" }), { status: 408 }));
    await readPage("https://x.com/p", b3);
    assert.equal(b3.credits, 0);
    answers.push(new Response(JSON.stringify({ code: "BAD_REQUEST", creditsUsed: 1 }), { status: 400 }), new Response(JSON.stringify({ code: "BAD_REQUEST" }), { status: 400 }));
    await readPage("https://x.com/p", b2);
    assert.equal(b2.credits, 1); // reported 1 on the first, 0 on the retry
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("(27) page-facts call: structured outputs (JSON schema), default effort", async () => {
  let params: any = null;
  const client = { messages: { create: async (p: any) => { params = p; return { content: [{ type: "text", text: '{"pages":[{"url":"u"}]}' }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } };
  await extractPages(client, [page("x")], new Budget());
  assert.deepEqual(params.output_config, { format: { type: "json_schema", schema: EXTRACT_SCHEMA } });
  assert.equal(params.output_config.effort, undefined); // model default (rule 26 reverted)
  assert.equal(params.max_tokens, 3000);
  // every object in the schema lists all its keys as required, with additionalProperties false
  const check = (o: any) => {
    if (o?.type === "object") {
      assert.equal(o.additionalProperties, false);
      assert.deepEqual([...o.required].sort(), Object.keys(o.properties).sort());
      Object.values(o.properties).forEach(check);
    }
    if (o?.type === "array") check(o.items);
  };
  check(EXTRACT_SCHEMA);
  // the schema's category enum is the app's categories (+ "" for none)
  assert.equal(EXTRACT_SCHEMA.properties.pages.items.properties.category.enum.includes("Dress"), true);
});

// ---------- round 2026-12-03 (28) shorts synonyms ----------
test("(28) jean / denim / cut-off shorts are all shorts; jeans stay jeans; 'short sleeve' is not shorts", () => {
  for (const t of ["Jean Shorts", "Denim Shorts", "Parker Vintage Cut Off High Rise Denim Shorts", "AGOLDE Parker Denim Vintage Cutt Off Shorts", "Levi's 501 Cutoffs", "Cut-Offs", "Denim Bermuda Shorts", "Bermudas"]) {
    assert.equal(garmentType(t), "shorts", t);
  }
  assert.equal(garmentType("Wide Leg Cargo Jeans"), "jeans");
  assert.equal(garmentType("Jeans"), "jeans");
  assert.equal(garmentType("Short Sleeve Top"), "top");
  assert.equal(garmentType("Short Sleeve Tee"), "tshirt");
  assert.equal(garmentType("Denim Shirt"), "shirt");
  assert.equal(garmentType("Denim Skirt"), "skirt");
  // 3972: both AGOLDE shorts pages are the same type, so they flag alike against a guessed "Jeans"
  const agolde = label({ brand: "AGOLDE", sub_category: "Jeans", category: "Bottom", category_source: "guess" });
  const flag = (sub: string, name: string) => typeDiffersFromGuess(agolde, ex({ sub_category: sub, category: "Bottom", product_name: name }), name);
  assert.equal(flag("Jean Shorts", "AGOLDE Parker Denim Vintage Cutt Off Shorts"), true);
  assert.equal(flag("Denim Shorts", "Parker Vintage Cut Off High Rise Denim Shorts"), true);
  assert.equal(sameGarmentType("Jean Shorts", "Bottom", "Denim Shorts", "Bottom"), true);
});

test("(29) brand 'Unknown' (any case) counts as no brand: not searched, not a duplicate key, a page may fill it", () => {
  for (const b of ["Unknown", "UNKNOWN", " unknown "]) {
    assert.equal(labelFromItem(row({ brand: b })).brand, "", b);
    // product page fills a missing brand: "Unknown" is missing
    assert.equal(sourceChanges(row({ brand: b, subcategory: "Dress" }), cand({})).brand, "Reiss", b);
  }
  // a real brand is kept and never replaced by the page
  assert.equal(labelFromItem(row({ brand: "Reiss" })).brand, "Reiss");
  assert.equal(sourceChanges(row({ brand: "Reiss", subcategory: "Dress" }), cand({})).brand, undefined);
  // two "Unknown" items with the same reference are not duplicates
  assert.equal(isDuplicate(item("a", { brand: "Unknown" }), item("b", { brand: "unknown" })), false);
});

test("(30) no brand: barcode-only search allowed", () => {
  assert.equal(buildSearch1Query(label({ barcode: "8445791512981" })), "8445791512981"); // EAN-13
  assert.equal(buildSearch1Query(label({ barcode: "012345678905" })), "012345678905"); // UPC-A (12)
  assert.equal(buildSearch1Query(label({ barcode: "06688555716023" })), '"6688/555" OR "06688555"'); // 14-digit Inditex: open-web code search (test 34)
  // code + searchable barcode with nothing to narrow the code: the barcode is searched, not the code
  assert.equal(buildSearch1Query(label({ style_code: "122897", barcode: "012345678905" })), "012345678905");
});

test("(31) no brand: style code only with RN/CA or model name, never alone", () => {
  assert.equal(buildSearch1Query(label({ style_code: "AM0781" })), null);
  assert.equal(buildSearch1Query(label({ style_code: "AM0781", rn_ca: [] })), null);
  assert.equal(buildSearch1Query(label({ style_code: "AM0781", rn_ca: ["RN 52469"] })), "AM0781");
  assert.equal(buildSearch1Query(label({ style_code: "AM0781", rn_ca: ["CA 12345"] })), "AM0781");
  assert.equal(buildSearch1Query(label({ style_code: "AM0781", model_name: "PARKER" })), '"AM0781" PARKER');
  // RN / CA allow the search but are never part of the query
  assert.ok(!/RN|52469/.test(buildSearch1Query(label({ style_code: "AM0781", rn_ca: ["RN 52469"] })) ?? ""));
  // composition, size, country do not narrow a code
  assert.equal(buildSearch1Query(label({ style_code: "AM0781", composition: "100% cotton", size: "M" })), null);
  // a brand still searches brand + code without RN/CA
  assert.equal(buildSearch1Query(label({ brand: "Aritzia", style_code: "AM0781" })), "Aritzia AM0781");
});

test("(32) RN / CA read from label-read other_codes and from Tag Scan extracted fields", () => {
  assert.deepEqual(rnCaFromRaw({ other_codes: [{ label: "RN", value: "52469" }, { label: "CA", value: "12345" }, { label: "PO", value: "9" }] }), ["RN 52469", "CA 12345"]);
  assert.deepEqual(rnCaFromRaw({ other_codes: [{ label: "code", value: "RN 52469" }] }), ["RN 52469"]);
  assert.deepEqual(rnCaFromRaw({ extracted: { rn_number: "RN 52469", ca_number: "12345" } }), ["RN 52469", "CA 12345"]);
  assert.deepEqual(rnCaFromRaw({ extracted: { rn_number: "", ca_number: "N/A" } }), []);
  assert.deepEqual(rnCaFromRaw(null), []);
  assert.deepEqual(labelFromItem({ ...row(), raw_model_output: { extracted: { rn_number: "RN 52469" } } }).rn_ca, ["RN 52469"]);
});

test("(33) brand set by the person (brand_source 'user') is never overwritten; a found brand is a suggestion", () => {
  const strong = cand({ level: "exact" });
  // user's own brand: no brand change, suggestion offered
  assert.equal(sourceChanges(row({ brand: "Reiss Outlet", brand_source: "user" }), strong).brand, undefined);
  assert.equal(brandSuggestion(row({ brand: "Reiss Outlet", brand_source: "user" }), strong), "Reiss");
  // user-set "Unknown" is also protected
  for (const b of ["Unknown", "unknown"]) {
    assert.equal(sourceChanges(row({ brand: b, brand_source: "user" }), strong).brand, undefined, b);
    assert.equal(brandSuggestion(row({ brand: b, brand_source: "user" }), strong), "Reiss", b);
  }
  // same brand (any case): nothing to suggest
  assert.equal(brandSuggestion(row({ brand: "REISS", brand_source: "user" }), strong), "");
  // weak match: no suggestion
  assert.equal(brandSuggestion(row({ brand: "Unknown", brand_source: "user" }), cand({ level: "similar" as any })), "");
  // not set by the person: missing brand is still filled from the page, no suggestion
  assert.equal(sourceChanges(row({ brand: "Unknown", brand_source: null, subcategory: "Dress" }), strong).brand, "Reiss");
  assert.equal(brandSuggestion(row({ brand: "Unknown", brand_source: null }), strong), "");
  assert.equal(brandSuggestion(row({ brand: "REISS", brand_source: "label" }), strong), "");
});

test("(34) no brand + 14-digit Inditex barcode: Inditex group inferred, one open-web search for the code (no site:)", () => {
  const md = label({ style_code: "6688/555", color_code: "716", barcode: "06688555716023" });
  assert.deepEqual(inditexCodes(md), { section: "0", model: "6688", fabric: "555", colour: "716" });
  assert.deepEqual(inditexCodes(label({ barcode: "06688555716023" })), { section: "0", model: "6688", fabric: "555", colour: "716" }); // no style code
  assert.equal(inditexCodes(label({ brand: "Massimo Dutti", style_code: "6688/555", barcode: "06688555716023" })), null); // brand printed: normal rules
  assert.equal(inditexCodes(label({ style_code: "6688/556", barcode: "06688555716023" })), null); // codes disagree
  assert.equal(inditexCodes(label({ barcode: "06688555716024" })), null); // bad check digit
  assert.equal(inditexCodes(label({ barcode: "8445791512981" })), null); // 13 digits: not Inditex 14
  const q = inditexSearchQuery(md) ?? "";
  assert.equal(q, '"6688/555" OR "06688555"'); // both written forms: MMMM/FFF and URL form 0 + model + fabric
  assert.ok(!q.includes("site:"), "no site: restriction (0 results in every format tested)");
  assert.ok(!q.includes("06688555716023"), "barcode itself not searched");
  assert.equal(buildSearch1Query(md), q);
});

test("(35) Inditex-inferred label: only Inditex shop results are read; brand from shop host", () => {
  const md = label({ style_code: "6688/555", barcode: "06688555716023" });
  const h = (url: string, title = "Wool sweater", description = "Ref 6688/555/716") => ({ url, title, description });
  assert.equal(readableHit(md, h("https://www.massimodutti.com/es/jersey-lana-l06688555")), true);
  assert.equal(readableHit(md, h("https://www.zara.com/us/en/sweater-p06688555.html")), true);
  assert.equal(readableHit(md, h("https://www.ebay.com/itm/123")), false);
  assert.equal(readableHit(md, h("https://www.zillow.com/homedetails/6688-555")), false);
  assert.equal(inditexBrandForUrl("https://www.massimodutti.com/es/x"), "Massimo Dutti");
  assert.equal(inditexBrandForUrl("https://zara.com/us"), "Zara");
  assert.equal(inditexBrandForUrl("https://www.pullandbear.com/es/x"), "Pull&Bear");
  assert.equal(inditexBrandForUrl("https://notzara.com/x"), "");
  assert.equal(inditexBrandForUrl("https://www.ebay.com/x"), "");
});

test("(36) Inditex-inferred brand is never written, only suggested", () => {
  const strong = cand({ level: "exact", url: "https://www.massimodutti.com/es/x-l06688555", brand: "" });
  const item = row({ brand: null, brand_source: null, subcategory: "Dress" });
  // brand never in the changes, even though the item has no brand
  assert.equal(changesFor(item, cand({ level: "exact", brand: "Massimo Dutti" }), true).brand, undefined);
  assert.equal(changesFor(item, cand({ level: "exact", brand: "Massimo Dutti" }), true).brand_source, undefined);
  // category rules still apply
  assert.equal(changesFor(item, cand({ level: "exact" }), true).category, "Dress");
  // suggestion: the page's brand, else the Inditex shop it is on
  assert.equal(brandSuggestion(item, cand({ level: "exact", brand: "Massimo Dutti" }), true), "Massimo Dutti");
  assert.equal(brandSuggestion(item, strong, true), "Massimo Dutti");
  // weak match: nothing
  assert.equal(brandSuggestion(item, { ...strong, level: "similar" as any }, true), "");
  // not inferred (no Inditex rule): unchanged behaviour, brand filled, no suggestion
  assert.equal(changesFor(item, cand({ level: "exact", brand: "Reiss" }), false).brand, "Reiss");
  assert.equal(brandSuggestion(item, cand({ level: "exact", brand: "Reiss" }), false), "");
});

test("(37) Inditex strict match: model AND fabric exactly (6688/555 vs 6688/588 and 6688/597)", () => {
  const c = inditexCodes(label({ style_code: "6688/555", barcode: "06688555716023" }))!;
  assert.equal(inditexUrlCode(c), "06688555");
  // URL forms l0MMMMFFF / p0MMMMFFF
  assert.equal(inditexStrictMatch(c, "https://www.massimodutti.com/es/jersey-l06688555", ""), true);
  assert.equal(inditexStrictMatch(c, "https://www.zara.com/us/en/sweater-p06688555.html", ""), true);
  assert.equal(inditexStrictMatch(c, "https://www.massimodutti.com/es/jersey-l06688555?colorId=716", ""), true);
  // text form MMMM/FFF
  assert.equal(inditexStrictMatch(c, "https://x.example/p", "Ref. 6688/555/716"), true);
  assert.equal(inditexStrictMatch(c, "https://x.example/p", "REF 6688 / 555"), true);
  // same model, different fabric: no match
  for (const f of ["588", "597"]) {
    assert.equal(inditexStrictMatch(c, `https://www.massimodutti.com/es/jersey-l06688${f}`, ""), false, f);
    assert.equal(inditexStrictMatch(c, `https://www.zara.com/us/en/x-p06688${f}.html`, ""), false, f);
    assert.equal(inditexStrictMatch(c, "https://x.example/p", `Ref. 6688/${f}/716`), false, f);
  }
  // digits glued on either side are not a match
  assert.equal(inditexStrictMatch(c, "https://x.example/p", "16688/555"), false);
  assert.equal(inditexStrictMatch(c, "https://x.example/p", "6688/5551"), false);
  assert.equal(inditexStrictMatch(c, "https://x.example/l066885551", ""), false);
  // the code without l/p in the address is not the product address form
  assert.equal(inditexStrictMatch(c, "https://x.example/06688555", ""), false);
});

test("(38) Inditex hits: any allowed site with a strict match; one Inditex shop market per product", () => {
  const c = inditexCodes(label({ style_code: "6688/555", barcode: "06688555716023" }))!;
  const h = (url: string, title = "", description = "") => ({ url, title, description });
  const hits = [
    h("https://www.massimodutti.com/es/jersey-l06688555", "Wool jersey"),
    h("https://www.massimodutti.com/es/jersey-l06688588", "Wool jersey"), // near-miss: other fabric
    h("https://www.zara.com/us/en/x-p06688597.html"), // near-miss
    h("https://www.ebay.com/itm/1", "Massimo Dutti jumper ref 6688/555/716"),
    h("https://www.pinterest.com/pin/123/", "6688/555 Massimo Dutti"),
    h("https://www.instagram.com/p/abc/", "6688/555"),
    h("https://www.instagram.com/reel/abc/", "6688/555"),
    h("https://www.facebook.com/x", "6688/555"),
    h("https://www.zillow.com/homedetails/6688-555"),
  ];
  const open = inditexReadableHits(c, hits, new Set()).map((x) => x.url);
  assert.deepEqual(open, [
    "https://www.massimodutti.com/es/jersey-l06688555",
    "https://www.ebay.com/itm/1",
    "https://www.pinterest.com/pin/123/",
    "https://www.instagram.com/p/abc/",
  ]);
  // only near-misses: nothing is read
  assert.deepEqual(inditexReadableHits(c, hits.slice(1, 3), new Set()), []);
  // already read: not again
  assert.deepEqual(inditexReadableHits(c, hits.slice(0, 1), new Set(["https://www.massimodutti.com/es/jersey-l06688555"])), []);
  // same product on two Inditex shop markets (3975: /dz/ and /sa/): only the first is read
  const markets = [h("https://www.massimodutti.com/dz/x-l06688555"), h("https://www.massimodutti.com/sa/x-l06688555"), h("https://www.ebay.com/itm/2", "ref 6688/555")];
  assert.deepEqual(inditexReadableHits(c, markets, new Set()).map((x) => x.url), ["https://www.massimodutti.com/dz/x-l06688555", "https://www.ebay.com/itm/2"]);
});

test("(39) Inditex search query: both written forms, open web; none when a brand is printed", () => {
  const md = label({ style_code: "6688/555", barcode: "06688555716023" });
  assert.equal(inditexSearchQuery(md), '"6688/555" OR "06688555"');
  assert.equal(inditexSearchQuery(label({ brand: "Massimo Dutti", style_code: "6688/555", barcode: "06688555716023" })), null);
});

test("(40) Inditex shop hint: first strict match on an Inditex shop gives brand + type hint", () => {
  const c = inditexCodes(label({ style_code: "5731/548", barcode: "05731548721014" }))!;
  const h = (url: string, title = "", description = "") => ({ url, title, description });
  const hint = inditexShopHint(c, [
    h("https://www.ebay.com/itm/9", "Massimo Dutti 5731/548 knit"), // not a shop
    h("https://www.massimodutti.com/dz/x-l05731588", "Knit"), // near-miss
    h("https://www.massimodutti.com/dz/x-l05731548", "Short-sleeve knit sweater - Massimo Dutti", "Viscose 74%"),
    h("https://www.zara.com/us/x-p05731548.html", "Other"),
  ]);
  assert.deepEqual(hint, {
    brand: "Massimo Dutti",
    url: "https://www.massimodutti.com/dz/x-l05731548",
    type_hint: "Short-sleeve knit sweater - Massimo Dutti", // title only
  });
  assert.equal(inditexShopHint(c, [h("https://www.ebay.com/itm/9", "5731/548")]), null);
  assert.equal(inditexShopHint(c, [h("https://www.massimodutti.com/dz/x-l05731588")]), null);
});

test("(41) Inditex no-brand lookup (3975): one open-web search; shop page 404 → brand suggested from the domain, type hint, nothing written", async () => {
  const item: ItemRow = {
    id: "item-md", user_id: "u", brand: "Unknown", brand_source: null, category: "Outerwear", subcategory: "Puffer",
    category_source: "guess", style_code: "5731/548", color_code: "721", barcode: "05731548721014", size: "XS", color_names: ["Brown"],
    raw_model_output: { garment_colour: "Brown", classification: { colors: ["Brown"], pattern: "Solid" } }, display_image_source: "emoji",
  };
  const shop = (m: string) => ({ url: `https://www.massimodutti.com/${m}/sweater-l05731548`, title: "Short-sleeve knit sweater - Massimo Dutti", description: "Viscose 74%, polyester 15%" });
  const reads: string[] = [];
  const r = await fakeRun({
    clock: { t: 0 },
    item,
    results: [shop("dz"), shop("sa"), { url: "https://www.airflowresearch.com/top-end-kits/c274", title: "Top End Kits", description: "" }],
    pages: {}, // every read: 404
    onRead: (u) => reads.push(u),
  });
  assert.deepEqual(r.queries, ['"5731/548" OR "05731548"']); // one search, no site:
  assert.deepEqual(reads, ["https://www.massimodutti.com/dz/sweater-l05731548"]); // one market read, not both
  assert.equal(r.out.body.brand_suggestion, "Massimo Dutti");
  assert.equal(r.out.body.type_hint, "Short-sleeve knit sweater - Massimo Dutti"); // title only
  assert.equal(r.out.body.lookup.searches.length, 1);
  assert.equal(r.out.body.lookup.searches[0].credits_reported, 2);
  // nothing written: no brand, no type change
  assert.ok(r.log.updates.length > 0, "item row updated (match level)");
  for (const u of r.log.updates) {
    assert.equal(u.row?.brand, undefined);
    assert.equal(u.row?.brand_source, undefined);
    assert.equal(u.row?.category, undefined);
    assert.equal(u.row?.subcategory, undefined);
  }
});

import { isBlockedCountry, dropBlockedCountry, BLOCKED_COUNTRY_CODES } from "../../api/_lib/lookup/blocked-countries.ts";

test("(42) blocked countries: host ending .ir .cu .kp .sy .ru .by or a /ir/ … market path; /dz/ and /sa/ allowed", () => {
  assert.deepEqual([...BLOCKED_COUNTRY_CODES], ["ir", "cu", "kp", "sy", "ru", "by"]);
  for (const u of [
    "https://shop.example.ru/item/1", "https://www.zara.ir/x", "https://a.cu/p", "https://b.kp/p", "https://c.sy/p", "https://d.by/p",
    "https://www.massimodutti.com/ir/sweater-l05731548", "https://www.zara.com/RU/en/x-p06688555.html", "https://www.ebay.com/by",
  ]) assert.equal(isBlockedCountry(u), true, u);
  for (const u of [
    "https://www.massimodutti.com/dz/sweater-l05731548", "https://www.massimodutti.com/sa/sweater-l05731548",
    "https://www.zara.com/us/en/x.html", "https://www.ebay.com/itm/1", "https://www.rusty.com/p", "https://www.massimodutti.com/es/ru-sweater",
    "https://www.ebay.com/byname/1", "https://www.example.com.au/p",
  ]) assert.equal(isBlockedCountry(u), false, u);
  const d = dropBlockedCountry([{ url: "https://shop.example.ru/1" }, { url: "https://www.ebay.com/itm/1" }, { url: "https://shop.example.ru/2" }, { url: "https://www.massimodutti.com/ir/x" }]);
  assert.deepEqual(d.kept.map((x) => x.url), ["https://www.ebay.com/itm/1"]);
  assert.deepEqual(d.blocked, ["shop.example.ru", "massimodutti.com"]); // domain only, each once
});

test("(43) Inditex: .ru result and /ir/ market are dropped and never read; the next allowed market is used", async () => {
  const item: ItemRow = {
    id: "item-md2", user_id: "u", brand: "Unknown", brand_source: null, category: "Top", subcategory: "Sweater",
    category_source: "guess", style_code: "5731/548", color_code: "721", barcode: "05731548721014", size: "XS", color_names: ["Brown"],
    raw_model_output: { garment_colour: "Brown", classification: { colors: ["Brown"], pattern: "Solid" } }, display_image_source: "emoji",
  };
  const reads: string[] = [];
  const r = await fakeRun({
    clock: { t: 0 },
    item,
    results: [
      { url: "https://moda.example.ru/item/5731-548", title: "Massimo Dutti 5731/548 sweater", description: "ref 5731/548" },
      { url: "https://www.massimodutti.com/ir/sweater-l05731548", title: "Iran market sweater", description: "" },
      { url: "https://www.massimodutti.com/dz/sweater-l05731548", title: "Knit sweater - Massimo Dutti", description: "" },
    ],
    pages: {},
    onRead: (u) => reads.push(u),
  });
  assert.deepEqual(reads, ["https://www.massimodutti.com/dz/sweater-l05731548"]);
  assert.equal(r.out.body.brand_suggestion, "Massimo Dutti");
  assert.equal(r.out.body.type_hint, "Knit sweater - Massimo Dutti"); // from /dz/, not the /ir/ title
  const row = r.log.inserts.find((i) => i.table === "match_attempts")?.rows.find((x: any) => x.decode_method === "lookup:search1");
  assert.deepEqual(row.candidate.blocked_country, ["moda.example.ru", "massimodutti.com"]);
  assert.equal(row.candidate.results, 3);
  assert.ok(!JSON.stringify(row.candidate.kept).includes("/ir/"));
});

test("(44) branded lookup: a .ru result is dropped before reading, others still read", async () => {
  const reads: string[] = [];
  const ru = { url: "https://vince-shop.example.ru/V803679902", title: "Vince V803679902 cashmere sweater", description: "Style V803679902 sweater" };
  const r = await fakeRun({
    clock: { t: 0 },
    results: [ru, listing(1)],
    pages: { "https://www.ebay.com/itm/100001": { status: 200, markdown: "Vince sweater Style V803679902 camel", title: "Vince sweater" } },
    onRead: (u) => reads.push(u),
  });
  assert.ok(!reads.some((u) => u.includes(".ru")), reads.join(","));
  assert.ok(reads.includes("https://www.ebay.com/itm/100001"));
  const row = r.log.inserts.find((i) => i.table === "match_attempts")?.rows.find((x: any) => x.decode_method === "lookup:search1");
  assert.deepEqual(row.candidate.blocked_country, ["vince-shop.example.ru"]);
});

import { categorySourceFor } from "../../src/lib/categorySource.ts";

test("(45) category_source per channel; a new Camera item ('guess') lets the lookup's guessed-type rule apply", () => {
  // Tag Scan: printed type → label, otherwise guess; an actual change → user
  assert.equal(categorySourceFor("tag", { aiSource: "label" }), "label");
  assert.equal(categorySourceFor("tag", { aiSource: "guess" }), "guess");
  assert.equal(categorySourceFor("tag", { aiSource: undefined }), "guess");
  assert.equal(categorySourceFor("tag", { aiSource: "label", userChanged: true }), "user");
  // Camera: guess, unless the person changed the type
  assert.equal(categorySourceFor("camera"), "guess");
  assert.equal(categorySourceFor("camera", { userChanged: false }), "guess");
  assert.equal(categorySourceFor("camera", { userChanged: true }), "user");
  // Manual: always the person's own
  assert.equal(categorySourceFor("manual"), "user");

  // A Camera item as now saved: an exact page replaces the guessed type (rule 4)
  const camera = row({ category: "Top", subcategory: "Sweater", category_source: categorySourceFor("camera"), brand_source: null });
  assert.deepEqual(sourceChanges(camera, cand({ level: "exact" })), { category: "Dress", subcategory: "Midi Dress", category_source: "product_page", emoji: "👗" });
  // Before this change the column was saved empty: the rule never applied
  assert.deepEqual(sourceChanges(row({ category: "Top", subcategory: "Sweater", category_source: null, brand_source: null }), cand({ level: "exact" })), {});
  // A type the person changed on the confirm screen is never replaced
  assert.deepEqual(sourceChanges(row({ category_source: categorySourceFor("camera", { userChanged: true }) }), cand({ level: "exact" })), {});
});

// ---------- feat/photo-link (Sharon 2026-12-15) ----------
import { normalizeBrand, brandCompareKey } from "../../shared/brandNormalize.ts";
import { autoLookupWanted, hasCode, parseSettings, picturesOn, pickRetries, utcDayStart, DEFAULT_SETTINGS, MAX_RETRIES_PER_LOAD, nextWaveRequest } from "../../api/_lib/lookup/auto.ts";
import { pictureSuggestionsFrom, PICTURE_LEVELS } from "../../api/_lib/lookup/pipeline.ts";
import { brandKey } from "../../api/_lib/lookup/brand-aliases.ts";

test("(46) brand normalization: company / legal names become the brand", () => {
  assert.deepEqual(normalizeBrand("PULL & BEAR ESPAÑA S.A."), { brand: "Pull&Bear", inditex: false, changed: true });
  assert.equal(normalizeBrand("Pull & Bear España, S.A.").brand, "Pull&Bear");
  assert.equal(normalizeBrand("PULL&BEAR").brand, "Pull&Bear");
  assert.equal(normalizeBrand("ZARA ESPAÑA S.A.").brand, "Zara");
  assert.equal(normalizeBrand("BERSHKA BSK ESPAÑA S.A.").brand, "Bershka");
  assert.equal(normalizeBrand("Stradivarius España S.A.").brand, "Stradivarius");
  assert.equal(normalizeBrand("MASSIMO DUTTI S.A.").brand, "Massimo Dutti");
  assert.equal(normalizeBrand("OYSHO ESPAÑA S.A.").brand, "Oysho");
  assert.equal(normalizeBrand("PUNTO FA, S.L.").brand, "Mango");
  assert.equal(normalizeBrand("H & M Hennes & Mauritz AB").brand, "H&M");
  // "S. A." written with a space
  assert.equal(normalizeBrand("PULL & BEAR S. A.").brand, "Pull&Bear");
  // Unknown company: legal words removed, own spelling kept
  assert.equal(normalizeBrand("Reiss Limited").brand, "Reiss");
  assert.equal(normalizeBrand("Aritzia LP").brand, "Aritzia LP"); // unknown form left as is
  assert.equal(normalizeBrand("Tommy Hilfiger Europe B.V.").brand, "Tommy Hilfiger");
});

test("(47) brand normalization: Inditex group name is no brand; plain brands and placeholders unchanged", () => {
  for (const g of ["ITX", "itx", "Inditex", "INDUSTRIA DE DISEÑO TEXTIL, S.A.", "Industria de Diseno Textil SA", "ITX MERKEN B.V.", "ITX Merken BV"]) {
    assert.deepEqual(normalizeBrand(g), { brand: "", inditex: true, changed: true }, g);
  }
  assert.deepEqual(normalizeBrand("Vince"), { brand: "Vince", inditex: false, changed: false });
  assert.deepEqual(normalizeBrand("  Vince  "), { brand: "Vince", inditex: false, changed: false });
  assert.deepEqual(normalizeBrand("& Other Stories"), { brand: "& Other Stories", inditex: false, changed: false });
  assert.deepEqual(normalizeBrand("A|X Armani Exchange"), { brand: "A|X Armani Exchange", inditex: false, changed: false });
  for (const p of ["", "Unknown", "unknown", "N/A", null, undefined]) {
    assert.deepEqual(normalizeBrand(p as any), { brand: "", inditex: false, changed: false });
  }
  // A single word is never removed, even when it is also a legal word
  assert.equal(normalizeBrand("Co").brand, "Co");
});

test("(48) user-typed brand is compared normalized (stored as typed)", () => {
  assert.equal(brandCompareKey("PULL & BEAR ESPAÑA S.A."), "pullbear");
  assert.equal(brandCompareKey("pull&bear"), "pullbear");
  assert.equal(brandCompareKey("ITX"), "");
  assert.equal(brandKey("PULL & BEAR ESPAÑA S.A."), brandKey("Pull&Bear"));
  assert.ok(brandsAgree("PULL & BEAR ESPAÑA S.A.", "Pull&Bear", "https://www.ebay.com/itm/1"));
  // labelFromItem searches the normalized brand; ITX → no brand (Inditex route)
  assert.equal(labelFromItem(row({ brand: "PULL & BEAR ESPAÑA S.A." })).brand, "Pull&Bear");
  assert.equal(labelFromItem(row({ brand: "ITX" })).brand, "");
  // A typed company name with the same brand found: no "Found: X. Use it?"
  const typed = row({ brand: "PULL & BEAR ESPAÑA S.A.", brand_source: "user" });
  assert.equal(brandSuggestion(typed, cand({ level: "exact", brand: "Pull&Bear" })), "");
  assert.equal(brandSuggestion(typed, cand({ level: "exact", brand: "Bershka" })), "Bershka");
});

test("(49) automatic lookup: needs a code; pictures off → only missing brand or guessed category", () => {
  const code = { style_code: "4239/311", barcode: null };
  assert.equal(hasCode({ style_code: " ", barcode: "123" }), false);
  assert.equal(hasCode({ style_code: null, barcode: "06688555716023" }), true);
  assert.equal(autoLookupWanted({ ...code, brand: "Unknown", category_source: "label" }, true), true);
  assert.equal(autoLookupWanted({ ...code, brand: "Zara", category_source: "label" }, true), true);
  assert.equal(autoLookupWanted({ style_code: null, barcode: null, brand: "", category_source: "guess" }, true), false);
  // pictures off
  assert.equal(autoLookupWanted({ ...code, brand: "Zara", category_source: "label" }, false), false);
  assert.equal(autoLookupWanted({ ...code, brand: "Zara", category_source: "user" }, false), false);
  assert.equal(autoLookupWanted({ ...code, brand: "Zara", category_source: "guess" }, false), true);
  assert.equal(autoLookupWanted({ ...code, brand: "Unknown", category_source: "label" }, false), true);
  assert.equal(autoLookupWanted({ ...code, brand: "", category_source: "label" }, false), true);
  assert.equal(autoLookupWanted({ ...code, brand: "ITX", category_source: "label" }, false), true);
});

test("(50) settings: jsonb values, defaults, pictures per mode", () => {
  assert.deepEqual(DEFAULT_SETTINGS, { webImages: "off", userDaily: 30, globalDailyCredits: 1000 });
  assert.deepEqual(parseSettings([]), DEFAULT_SETTINGS);
  assert.deepEqual(
    parseSettings([{ key: "web_images", value: "pilot" }, { key: "lookup_user_daily", value: 12 }, { key: "lookup_global_daily_credits", value: "500" }]),
    { webImages: "pilot", userDaily: 12, globalDailyCredits: 500 }
  );
  assert.equal(parseSettings([{ key: "web_images", value: "yes" }]).webImages, "off");
  assert.equal(parseSettings([{ key: "lookup_user_daily", value: -1 }]).userDaily, 30);
  assert.equal(picturesOn("off", true), false);
  assert.equal(picturesOn("pilot", false), false);
  assert.equal(picturesOn("pilot", true), true);
  assert.equal(picturesOn("all", false), true);
});

test("(51) safety net on load: stuck, never ran, deferred before today; at most 3", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const base = { style_code: "4239/311", barcode: null };
  const rows = [
    { id: "stuck", ...base, review_status: "searching", created_at: ago(3_600_000), updated_at: ago(5 * 60_000) },
    { id: "fresh-search", ...base, review_status: "searching", created_at: ago(60_000), updated_at: ago(30_000) },
    { id: "never", ...base, review_status: null, created_at: ago(10 * 60_000), updated_at: ago(10 * 60_000) },
    { id: "just-saved", ...base, review_status: null, created_at: ago(30_000), updated_at: ago(30_000) },
    { id: "old-never", ...base, review_status: null, created_at: ago(2 * 86_400_000), updated_at: ago(2 * 86_400_000) },
    { id: "deferred-yesterday", ...base, review_status: "deferred", created_at: ago(86_400_000), updated_at: "2026-12-14T23:00:00Z" },
    { id: "deferred-today", ...base, review_status: "deferred", created_at: ago(3_600_000), updated_at: "2026-12-15T01:00:00Z" },
    { id: "no-code", style_code: null, barcode: null, review_status: null, created_at: ago(10 * 60_000), updated_at: ago(10 * 60_000) },
    { id: "ready", ...base, review_status: "ready", created_at: ago(10 * 60_000), updated_at: ago(10 * 60_000) },
  ];
  assert.deepEqual(pickRetries(rows, now), ["stuck", "never", "deferred-yesterday"]);
  const many = Array.from({ length: 6 }, (_, i) => ({ ...rows[0], id: "s" + i }));
  assert.equal(pickRetries(many, now).length, MAX_RETRIES_PER_LOAD);
  assert.equal(utcDayStart(new Date(now)), "2026-12-15T00:00:00.000Z");
});

test("(52) picture suggestions: exact / other colour / same model only; https; no duplicates", () => {
  assert.deepEqual([...PICTURE_LEVELS], ["exact", "other_colour", "same_model"]);
  const out = pictureSuggestionsFrom([
    cand({ level: "exact", image_url: "https://img.example/a.jpg", url: "https://www.zara.com/p1", domain: "zara.com" }),
    cand({ level: "other_colour", image_url: "https://img.example/b.jpg", url: "https://www.zara.com/p2", domain: "zara.com", proof_url: "https://www.ebay.com/itm/9" }),
    cand({ level: "same_model", image_url: "https://img.example/c.jpg", url: "https://www.reiss.com/p/1" }),
    cand({ level: "similar", image_url: "https://img.example/d.jpg" }), // never offered
    cand({ level: "none", image_url: "https://img.example/e.jpg" }),
    cand({ level: "exact", image_url: "" }), // no picture
    cand({ level: "exact", image_url: "http://img.example/f.jpg" }), // not https
    cand({ level: "exact", image_url: "https://img.example/a.jpg", url: "https://www.ebay.com/itm/2" }), // same picture twice
  ]);
  assert.deepEqual(out.map((p) => [p.match_level, p.image_url]), [
    ["exact", "https://img.example/a.jpg"],
    ["other_colour", "https://img.example/b.jpg"],
    ["same_model", "https://img.example/c.jpg"],
  ]);
  assert.equal(out[1].proof_url, "https://www.ebay.com/itm/9");
  assert.equal(out[0].proof_url, null);
  assert.equal(out[0].site, "zara.com");
});

test("(53) next deferred wave: secret only to this deployment's own address; bypass header when set", () => {
  const env = { VERCEL_URL: "digital-closet-abc123.vercel.app", VERCEL_BRANCH_URL: "digital-closet-git-feat-x.vercel.app", VERCEL_PROJECT_PRODUCTION_URL: "closet.example.com" };
  const own = nextWaveRequest(2, "closet.example.com", "s".repeat(20), env)!;
  assert.equal(own.url, "https://closet.example.com/api/lookup-deferred?depth=2");
  assert.equal(own.headers.authorization, "Bearer " + "s".repeat(20));
  assert.equal(own.headers["x-vercel-protection-bypass"], undefined);
  // A forged host header never receives the secret.
  assert.equal(nextWaveRequest(1, "evil.example.net", "s".repeat(20), env)!.url, "https://digital-closet-abc123.vercel.app/api/lookup-deferred?depth=1");
  assert.equal(nextWaveRequest(1, "closet.example.com.evil.net", "s".repeat(20), env)!.url.startsWith("https://digital-closet-abc123.vercel.app/"), true);
  // Not on Vercel: nowhere to send it.
  assert.equal(nextWaveRequest(1, "localhost:3000", "s".repeat(20), {}), null);
  const withBypass = nextWaveRequest(1, "", "s".repeat(20), { ...env, VERCEL_AUTOMATION_BYPASS_SECRET: "b".repeat(32) })!;
  assert.equal(withBypass.headers["x-vercel-protection-bypass"], "b".repeat(32));
});

test("(54) /api/lookup-deferred: 401 without or with a wrong CRON_SECRET, 500 when not configured, POST-only otherwise", async () => {
  const { default: handler } = await import("../../api/lookup-item.ts");
  const call = async (headers: Record<string, string>, method = "GET", query: any = { op: "deferred" }) => {
    let status = 0;
    let body: any = null;
    const res: any = { status(s: number) { status = s; return res; }, json(b: any) { body = b; return res; } };
    await handler({ method, query, headers, body: {} }, res);
    return { status, body };
  };
  const saved = { cron: process.env.CRON_SECRET, url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await call({ authorization: "Bearer anything-at-all-123" })).status, 500);
    process.env.CRON_SECRET = "unit-test-cron-secret-0123456789";
    assert.equal((await call({})).status, 401);
    assert.equal((await call({ authorization: "Bearer wrong-secret-wrong-secret-00" })).status, 401);
    assert.equal((await call({ authorization: "unit-test-cron-secret-0123456789" })).status, 401); // no "Bearer "
    assert.equal((await call({ authorization: "Bearer unit-test-cron-secret-012345678" })).status, 401); // one char short
    // Right secret gets past the check (then stops: no database settings in this test).
    assert.equal((await call({ authorization: "Bearer unit-test-cron-secret-0123456789" })).status, 500);
    assert.equal((await call({}, "GET", {})).status, 405);
  } finally {
    for (const [k, v] of [["CRON_SECRET", saved.cron], ["SUPABASE_URL", saved.url], ["SUPABASE_SERVICE_ROLE_KEY", saved.key]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

import { pickCatalogRow, catalogVerification, type CatalogRow } from "../../api/_lib/lookup/cache.ts";

const catRow = (over: Partial<CatalogRow> = {}): CatalogRow => ({
  id: "cat-a", brand: "Pull&Bear", style_code: "7684/359", color_code: "427", color_name: null, barcode: "07684359427386",
  name: "Jacket", source: "pullandbear.com", source_url: "https://www.pullandbear.com/p/1", proof_url: null,
  image_url: "https://static.pullandbear.net/a.jpg", retrieved_at: null, verified_by: "reference", ...over,
});

test("(55) shared catalog: verified rows only, normalized brand, colour rules", () => {
  const l = label({ brand: "PULL & BEAR ESPAÑA S.A.", style_code: "7684/359", color_code: "427" });
  assert.deepEqual(pickCatalogRow([catRow()], l), { row: catRow(), level: "exact" });
  assert.equal(pickCatalogRow([catRow({ verified_by: null })], l), null); // rows from before: never served
  assert.equal(pickCatalogRow([catRow({ color_code: "800" })], l), null); // other colour: not a hit
  assert.equal(pickCatalogRow([catRow({ brand: "Zara" })], l), null);
  assert.equal(pickCatalogRow([catRow({ image_url: null })], l), null);
  const noCode = label({ brand: "Pull&Bear", style_code: "7684/359", colors: ["Navy"] });
  assert.equal(pickCatalogRow([catRow({ color_code: null, color_name: "navy" })], noCode)?.level, "same_model"); // colour name only
  assert.equal(pickCatalogRow([catRow({ color_code: null, color_name: null })], noCode)?.level, "same_model");
  // Only a strict match may be written: exact with the barcode or reference on the page.
  assert.equal(catalogVerification({ level: "exact", evidence: "barcode" }), "barcode");
  assert.equal(catalogVerification({ level: "exact", evidence: "reference" }), "reference");
  for (const level of ["other_colour", "same_model", "similar", "none"] as const) {
    assert.equal(catalogVerification({ level, evidence: "reference" }), null);
  }
  assert.equal(catalogVerification({ level: "exact", evidence: "redirect" }), null);
});

test("(56) runLookup: a catalog hit is used before any search and costs 0 credits; the suggestion carries the catalog row", async () => {
  const log = { inserts: [] as any[], updates: [] as any[] };
  const catalogDb = () => {
    const builder = (table: string): any => {
      let mode: "list" | "one" | "single" = "list";
      const b: any = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") {
            const data = table === "product_catalog" ? (mode === "list" ? [catRow()] : catRow()) : mode === "single" ? { id: "x" } : mode === "one" ? null : [];
            return (res: any) => res({ data, error: null, count: 0 });
          }
          return (...args: any[]) => {
            if (prop === "maybeSingle") mode = "one";
            if (prop === "single") mode = "single";
            if (prop === "insert") log.inserts.push({ table, rows: args[0] });
            if (prop === "update") log.updates.push({ table, row: args[0] });
            return b;
          };
        },
      });
      return b;
    };
    return { from: builder };
  };
  let paid = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    if (/firecrawl|\/v2\/(search|scrape)/.test(String(input))) paid++;
    return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
  }) as any;
  let models = 0;
  const client = { messages: { create: async () => { models++; throw new Error("no model call expected"); } } };
  try {
    const item: ItemRow = {
      id: "item-b", user_id: "b", brand: "PULL & BEAR ESPAÑA S.A.", brand_source: "label", category: "Outerwear", subcategory: "Jacket",
      category_source: "label", style_code: "7684/359", color_code: "427", barcode: null, size: "M", color_names: ["Navy"],
      raw_model_output: {}, display_image_source: "emoji",
    };
    await runLookup({ admin: catalogDb(), userDb: catalogDb(), client, userId: "b", item, pilot: true, now: () => 0 });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(paid, 0);
  assert.equal(models, 0);
  const result = log.inserts.find((i) => i.table === "match_attempts")?.rows.find((r: any) => r.decode_method === "lookup:result");
  assert.equal(result.credits, 0);
  assert.equal(result.candidate.level, "exact");
  assert.equal(log.inserts.some((i) => i.table === "product_catalog"), false); // a hit is never written back
  const sugg = log.inserts.find((i) => i.table === "lookup_suggestions")?.rows ?? [];
  assert.equal(sugg.length, 1);
  assert.equal(sugg[0].catalog_id, "cat-a");
  assert.equal(sugg[0].match_level, "exact");
  assert.equal(sugg[0].user_id, "b");
});
