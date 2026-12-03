// Reference lookup: unit tests, no network (Brief B section 8.2).
// Run from the repo root:  npx tsx scripts/lookup-eval/unit-tests.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDirectUrls } from "../../api/_lib/lookup/direct-routes.ts";
import { isBlocked, isBrandSite, isLtkPost, isShoppingSite, listingFromUrl, normalizeUrl, pictureNotAllowed } from "../../api/_lib/lookup/blocked.ts";
import { Budget, MAX_CREDITS_PER_ITEM, MAX_MODEL_CALLS_PER_ITEM, LookupTimeout, stepTimeoutMs } from "../../api/_lib/lookup/budget.ts";
import { isDuplicate, validBarcode } from "../../api/_lib/lookup/duplicates.ts";
import { referenceInText, judgeLevel, colourCodesAfterReference, colourScore, isSupplierCode, garmentType, looksPrinted, patternFamily, itemPatternFamily, statedDepartment, differentColour, brandsAgree, brandNamedIn, ltkProductLink } from "../../api/_lib/lookup/extract.ts";
import { sourceChanges, chooseChanges, pickDistinct, titleKey, reviewStatusFor, readableHit, orderByColour, labelFromItem, type Candidate, type ItemRow, type LabelData } from "../../api/_lib/lookup/pipeline.ts";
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
test("same_model page replaces a guessed category (and the emoji)", () => {
  assert.deepEqual(sourceChanges(row(), cand({})), { category: "Dress", subcategory: "Midi Dress", category_source: "product_page", emoji: "👗" });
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
  assert.equal(buildSearch1Query(label({ style_code: "122897" })), "122897"); // lone code: no quotes
  assert.equal(buildSearch1Query(label({ style_code: "A9032-1206", model_name: "PARKER" })), '"A9032-1206" PARKER');
  assert.equal(buildSearch1Query(label({ brand: "Alo" })), null);
});
test("brand missing: 13-digit barcode first, 14-digit Inditex barcode never, short digit groups never alone", () => {
  assert.equal(buildSearch1Query(label({ style_code: "122897", barcode: "8445791512981" })), "8445791512981");
  assert.equal(buildSearch1Query(label({ style_code: "6688/555", barcode: "06688555716023" })), "6688/555");
  assert.equal(buildSearch1Query(label({ barcode: "06688555716023" })), null);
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
  assert.equal(judgeLevel(vince, vp, ex({ brand: "Vince", product_name: "Cardigan", sub_category: "Cardigan", colour: "Camel" })).level, "none");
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
  assert.deepEqual(chooseChanges(item, [a, b]), { category: "Top", subcategory: "Shirt", category_source: "product_page", emoji: "👕" });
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
    const out = await runLookup({ admin: fakeDb(log), userDb: fakeDb(log), client, userId: "u", item: vinceRow(), pilot: true, now: () => opts.clock.t });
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
