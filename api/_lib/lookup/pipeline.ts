// Reference lookup for ONE closet item (Brief B). Stages, stopping at the
// first exact match:
//   0 duplicate check · 1 cache · 2 direct brand route · 3 search 1 ·
//   4 read ≤ 2 candidate pages + extract · 5 search 2 · 6 compare two
//   candidates · 7 picture link check · 8 nothing usable → no picture.
// Hard cap per item: 6 Firecrawl credits, 2 small-model calls, 22 s.
// Results are written with the service key after the stages. When the time
// budget runs out, the lookup finishes with the best candidates found so far
// (cap_hit "time"); only with no candidate yet does it answer 202 and leave
// the item 'searching' (nothing but the cost log written).

import { CATEGORY_EMOJI, realBrand } from "../closet.js";
import { brandCompareKey, normalizeBrand } from "../../../shared/brandNormalize.js";
import {
  SOURCE_RANK,
  hostOf,
  isBlocked,
  isBrandSite,
  isLtkPost,
  isShoppingSite,
  listingFromUrl,
  normalizeUrl,
  pictureNotAllowed,
  sourceKind,
  type SourceKind,
} from "./blocked.js";
import {
  Budget,
  CREDITS_PAGE_READ,
  CREDITS_SEARCH_10,
  FIRECRAWL_USD_PER_CREDIT,
  LookupTimeout,
  MAX_CREDITS_PER_ITEM,
} from "./budget.js";
import { catalogVerification, findInCache, levelOfCatalogRow, upsertCatalog, type CatalogRow } from "./cache.js";
import { compareCandidates, mergeSame } from "./compare.js";
import {
  buildDirectUrls,
  inditexBrandForUrl,
  inditexCodes,
  inditexShopHint,
  inditexStrictMatch,
  looksLikeInditexProduct,
  type InditexCodes,
} from "./direct-routes.js";
import { dropBlockedCountry, isBlockedCountry } from "./blocked-countries.js";
import { findDuplicates, validBarcode, type DupMatch } from "./duplicates.js";
import {
  barcodeInText,
  colourOptions,
  colourScore,
  extractPages,
  pickColourVariant,
  verifiedImage,
  brandNamedIn,
  differentColour,
  fallbackExtract,
  ltkProductLink,
  garmentType,
  judgeLevel,
  statedDepartment,
  type Department,
  productCode,
  referenceInText,
  sameGarmentType,
  type Evidence,
  type Extracted,
} from "./extract.js";
import { checkImageLink } from "./link-check.js";
import {
  buildSearch1Query,
  buildSearch2Query,
  readPage,
  search1ByModelName,
  search1Retry,
  searchWeb,
  type PageRead,
  type SearchHit,
} from "./search.js";

export type MatchLevel = "exact" | "other_colour" | "same_model" | "similar" | "none";
export type ValueSource = "label" | "product_page" | "user" | "guess";
// "read" = a search 1 result; "rule9" = the brand-site same-type listing read
// when no search 1 result names the code (rule 9).
type Stage = "dup" | "cache" | "direct" | "search1" | "read" | "rule9" | "search2" | "ltk" | "compare" | "skip" | "none";

export const LEVEL_RANK: Record<MatchLevel, number> = { exact: 4, other_colour: 3, same_model: 2, similar: 1, none: 0 };
const STRONG: MatchLevel[] = ["exact", "other_colour", "same_model"];
const CONFIDENCE: Record<MatchLevel, number | null> = {
  exact: 0.95,
  other_colour: 0.85,
  same_model: 0.7,
  similar: 0.4,
  none: null,
};

// Item label data as the lookup sees it.
export interface LabelData {
  brand: string;
  style_code: string;
  color_code: string;
  barcode: string; // valid GTIN only, else ""
  size: string;
  model_name: string;
  category: string;
  sub_category: string;
  category_source: ValueSource | "";
  colors: string[];
  // Colour of the garment around the label (label read); falls back to the
  // first classification colour for items read before the field existed.
  garment_colour: string;
  // Label-read pattern (Solid, Striped, Graphic, ...); "" = unknown (plain).
  pattern: string;
  // Department printed on the label ("WOMAN" → women); "" = not stated.
  // Never taken from the user's profile (shops_for) or the size.
  department: Department | "";
  // Fabric composition printed on the label ("" = not read); logged only.
  composition?: string;
  // RN / CA numbers printed on the label (as printed). Never searched; with no
  // brand they are what allows a style-code search (Sharon 2026-12-12).
  rn_ca?: string[];
}

export interface ItemRow {
  id: string;
  user_id: string;
  brand: string | null;
  brand_source: string | null;
  category: string | null;
  subcategory: string | null;
  category_source: string | null;
  style_code: string | null;
  color_code: string | null;
  barcode: string | null;
  size: string | null;
  color_names: string[] | null;
  raw_model_output: any;
  display_image_source: string;
}

export const ITEM_COLUMNS =
  "id, user_id, brand, brand_source, category, subcategory, category_source, style_code, color_code, barcode, size, color_names, raw_model_output, display_image_source";

export interface Candidate {
  url: string;
  domain: string;
  kind: SourceKind;
  level: MatchLevel;
  reason: string;
  evidence: Evidence;
  stage: Stage;
  name: string;
  brand: string;
  category: string;
  sub_category: string;
  colour: string;
  department: string; // as stated on the page ("" = not stated)
  different_colour: boolean; // known colour outside the item's colour family
  image_url: string;
  proof_url: string;
  features: Extracted["features"];
  // Rule 23: the label's garment type is a guess and this page states another
  // one. Offered for the user to choose; never changes category.
  type_differs_from_guess?: boolean;
  references?: string[]; // references printed on the page (logged)
  composition?: string; // fabric composition on the page (logged)
  catalog_id?: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// model_name and colours are not closet_items columns: they come from the
// label-read JSON kept in raw_model_output (brief C saves it there).
export function labelFromItem(item: ItemRow): LabelData {
  const raw = item.raw_model_output && typeof item.raw_model_output === "object" ? item.raw_model_output : {};
  const rawColors = Array.isArray(raw?.classification?.colors) ? raw.classification.colors : [];
  const src = str(item.category_source);
  const colors = (Array.isArray(item.color_names) && item.color_names.length ? item.color_names : rawColors)
    .map(str)
    .filter(Boolean);
  return {
    // "Unknown" is the app's placeholder for no brand: never search on it.
    // Company names become the brand ("PULL & BEAR ESPAÑA S.A." → "Pull&Bear");
    // the Inditex group name ("ITX") is no brand, so the Inditex route runs.
    brand: normalizeBrand(realBrand(item.brand)).brand,
    style_code: str(item.style_code),
    color_code: str(item.color_code),
    barcode: validBarcode(item.barcode),
    size: str(item.size),
    model_name: str(raw.model_name),
    category: str(item.category),
    sub_category: str(item.subcategory),
    category_source: (["label", "product_page", "user", "guess"].includes(src) ? src : "") as LabelData["category_source"],
    colors,
    garment_colour: str(raw.garment_colour) || colors[0] || "",
    pattern: str(raw?.classification?.pattern),
    department: statedDepartment(
      (Array.isArray(raw.other_codes) ? raw.other_codes : []).flatMap((c: any) => [str(c?.label), str(c?.value)])
    ),
    composition: str(raw.composition),
    rn_ca: rnCaFromRaw(raw),
  };
}

// RN / CA numbers from the saved label read: label-read v2 keeps them in
// other_codes ({label: "RN", value: "52469"}), Tag Scan in extracted.rn_number
// and extracted.ca_number.
export function rnCaFromRaw(raw: any): string[] {
  const out: string[] = [];
  const add = (v: string) => {
    const t = v.replace(/\s+/g, " ").trim();
    if (t && !out.includes(t)) out.push(t);
  };
  const isRnCa = (s: string) => /^(RN|CA)\b/i.test(s.trim());
  for (const c of Array.isArray(raw?.other_codes) ? raw.other_codes : []) {
    const label = str(c?.label);
    const value = str(c?.value);
    if (!value) continue;
    if (isRnCa(label)) add(`${label.toUpperCase().slice(0, 2)} ${value.replace(/^(RN|CA)\s*/i, "")}`);
    else if (isRnCa(value)) add(value.toUpperCase());
  }
  const x = raw?.extracted && typeof raw.extracted === "object" ? raw.extracted : {};
  for (const [k, prefix] of [["rn_number", "RN"], ["ca_number", "CA"]] as const) {
    const v = str(x[k]);
    if (v && !/^(n\/a|none|unknown|null)$/i.test(v)) add(isRnCa(v) ? v.toUpperCase() : `${prefix} ${v}`);
  }
  return out;
}

// ---------- brand / category source rules (Brief B section 4) ----------

export interface ItemChanges {
  brand?: string;
  brand_source?: ValueSource;
  category?: string;
  subcategory?: string | null;
  category_source?: ValueSource;
  emoji?: string;
}

// Label wins. A product page may fill a missing brand, and replace a guessed
// category, only from an exact / other_colour / same_model match. A similar
// match never changes brand or category.
export function sourceChanges(item: ItemRow, cand: Candidate | null): ItemChanges {
  const out: ItemChanges = {};
  if (!cand || !STRONG.includes(cand.level)) return out;
  // A brand the person set (brand_source 'user', "Unknown" included) is never
  // overwritten: see brandSuggestion (Sharon 2026-12-12).
  const pageBrand = normalizeBrand(realBrand(cand.brand)).brand;
  if (!normalizeBrand(realBrand(item.brand)).brand && pageBrand && item.brand_source !== "user") {
    out.brand = pageBrand.slice(0, 80);
    out.brand_source = "product_page";
  }
  const cat = cand.category;
  // same_model gives its category only with the same garment type as the
  // label (Sharon 2026-12-03); otherwise the label's category and source stay.
  // A page whose type differs from a guessed type never changes the category
  // until the user accepts it (rule 23).
  const typeOk =
    !cand.type_differs_from_guess &&
    (cand.level !== "same_model" ||
      sameGarmentType(str(item.subcategory), str(item.category), cand.sub_category, cand.category, cand.name));
  if (
    typeOk &&
    item.category_source === "guess" &&
    cat &&
    Object.prototype.hasOwnProperty.call(CATEGORY_EMOJI, cat) &&
    (cat !== item.category || (cand.sub_category && cand.sub_category !== item.subcategory))
  ) {
    out.category = cat;
    out.subcategory = cand.sub_category ? cand.sub_category.slice(0, 60) : null;
    out.category_source = "product_page";
    if (item.display_image_source === "emoji") out.emoji = CATEGORY_EMOJI[cat];
  }
  return out;
}

// Brand the person set (brand_source 'user', "Unknown" included): a strong
// match's different brand is returned as a suggestion only ("Found: X. Use
// it?"); it is saved only when the person taps it. "" = no suggestion.
// Also (Sharon 2026-12-12) when the brand was only inferred from an Inditex
// barcode (no brand on the label): the page's brand, or the Inditex shop the
// page is on, is a suggestion and is never written.
export function brandSuggestion(item: ItemRow, cand: Candidate | null, inferredInditex = false): string {
  if (!cand || !STRONG.includes(cand.level)) return "";
  if (item.brand_source !== "user" && !inferredInditex) return "";
  const found = (normalizeBrand(realBrand(cand.brand)).brand || (inferredInditex ? inditexBrandForUrl(cand.url) : "")).slice(0, 80);
  if (!found) return "";
  // Compared normalized: "PULL & BEAR ESPAÑA S.A." typed = "Pull&Bear" found.
  return brandCompareKey(found) === brandCompareKey(realBrand(item.brand)) ? "" : found;
}

// Changes to write for the chosen candidate. Brand inferred via the Inditex
// barcode is never written (it is returned as a suggestion instead).
export function changesFor(item: ItemRow, cand: Candidate, inferredInditex: boolean): ItemChanges {
  const out = sourceChanges(item, cand);
  if (inferredInditex) {
    delete out.brand;
    delete out.brand_source;
  }
  return out;
}

// Rule 4 (Sharon 2026-11-30): in "choose", when every candidate states the
// same garment type, that type replaces a guessed category (source
// product_page). If they disagree, the guess stays. Brand is not touched.
export function chooseChanges(item: ItemRow, cands: Candidate[]): ItemChanges {
  if (cands.length < 2 || !cands.every((c) => STRONG.includes(c.level))) return {};
  if (cands.some((c) => c.type_differs_from_guess)) return {}; // rule 23
  const cat = cands[0].category;
  if (!cat || !cands.every((c) => c.category === cat)) return {};
  const types = cands.map((c) => garmentType(c.sub_category) || garmentType(c.name));
  if (!types.every((t) => t === types[0])) return {};
  return sourceChanges(item, { ...cands[0], brand: "", sub_category: types[0] ? cands[0].sub_category : "" });
}

export function reviewStatusFor(
  level: MatchLevel,
  candidates: number,
  duplicate: boolean,
  hasCategory: boolean,
  typeDiffersFromGuess = false
): string {
  if (duplicate) return "duplicate";
  if (candidates >= 2) return "choose";
  // Rule 23: a candidate whose type differs from the guessed type → the user chooses.
  if (typeDiffersFromGuess && candidates >= 1 && level !== "none") return "choose";
  if (candidates === 0 || level === "none") return hasCategory ? "no_picture" : "needs_info";
  return level === "exact" || level === "other_colour" ? "ready" : "similar";
}

// ---------- the run ----------

export interface LookupContext {
  admin: any; // service-key client
  userDb: any; // user-token client (RLS), or the service client for the automatic lookup (queries pinned to userId)
  client: any; // Anthropic client
  userId: string;
  item: ItemRow;
  pilot: boolean; // profiles.web_image_pilot
  now?: () => number;
}

export interface LookupOutcome {
  httpStatus: 200 | 202;
  body: any;
}

interface LogRow {
  decode_method: string;
  search_query?: string | null;
  candidate?: any;
  candidate_catalog_id?: string | null;
  confidence?: number | null;
  response_ms: number;
  cost_usd: number;
  credits?: number; // Firecrawl credits of the whole lookup (lookup:result row only)
}

interface PageHit {
  page: PageRead;
  stage: Stage;
  redirectedProduct: boolean;
}

// Title + snippet of a search result (rule 3 looks at these only).
function hitText(h: SearchHit): string {
  return `${h.title}\n${h.description}`;
}

// Inditex (no brand) search results that may be read: strict model + fabric
// match in the address, title or snippet, on any site not blocked: resale,
// Pinterest and Instagram posts may give the picture (Sharon 2026-12-12; the
// brand is then only a suggestion). Reels and Facebook stay excluded. The
// same product on several Inditex shop markets (/dz/…-l05731548,
// /sa/…-l05731548) is read once: the first one.
export function inditexReadableHits(c: InditexCodes, hits: SearchHit[], seen: Set<string>): SearchHit[] {
  let shopTaken = false;
  return hits.filter((h) => {
    if (isBlocked(h.url) || seen.has(normalizeUrl(h.url))) return false;
    if (pictureNotAllowed(h.url) && !/(^|\.)instagram\.com$/.test(hostOf(h.url))) return false;
    if (!inditexStrictMatch(c, h.url, hitText(h))) return false;
    if (inditexBrandForUrl(h.url)) {
      if (shopTaken) return false;
      shopTaken = true;
    }
    return true;
  });
}

// The product code (not a supplier code) or the barcode is in the text.
export function hasEvidence(label: LabelData, text: string): boolean {
  const code = productCode(label.style_code);
  return (
    (!!label.barcode && barcodeInText(label.barcode, text)) ||
    (!!code && referenceInText(code, text) === "full")
  );
}

function brandInText(brand: string, text: string): boolean {
  return brandNamedIn(brand, text);
}

// The product a search result names, for "never read two results naming the
// same product": the longest part of the title between separators (drops
// "| Vince", "- eBay", "Vince -"), letters and digits only.
export function titleKey(title: string): string {
  const parts = title.split(/\s[|–—-]\s|\s·\s/).map((p) => p.trim());
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a), "");
  return longest.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\.\.\.$/, "").trim();
}

// Up to n results to read: each URL once (tracking parameters dropped), never
// two results naming the same product, nothing already read.
export function pickDistinct(hits: SearchHit[], n: number, seenUrls: Set<string>, seenTitles: Set<string>): SearchHit[] {
  const out: SearchHit[] = [];
  const urls = new Set(seenUrls);
  const titles = new Set(seenTitles);
  for (const h of hits) {
    if (out.length >= n) break;
    const u = normalizeUrl(h.url);
    const t = titleKey(h.title);
    if (urls.has(u) || (t && titles.has(t))) continue;
    urls.add(u);
    if (t) titles.add(t);
    out.push({ ...h, url: u });
  }
  return out;
}

const CLOTHING_WORD =
  /(?<![a-z])(dress|shirt|t-shirt|tee|top|blouse|jacket|coat|puffer|parka|fleece|blazer|sweater|jumper|pullover|cardigan|knit|knitwear|hoodie|sweatshirt|trousers|pants|jeans|denim|shorts|skirt|leggings|tights|bra|bodysuit|jumpsuit|vest|gilet|clothing|apparel|garment|fashion|womens?|mens?|women's|men's|outerwear|sportswear|activewear)s?(?![a-z])/i;

export function hasClothingWord(text: string): boolean {
  return CLOTHING_WORD.test(text);
}

// Which search results may be read (Sharon 2026-11-30), from the title and
// snippet only, for every lookup; .gov / .edu sites are already blocked.
//   * brand unknown: the snippet holds the code or barcode AND a clothing
//     word, or the result is on a known shopping / resale site;
//   * brand known (label or a matched page): the same, where the brand also
//     counts as the code, and the brand's own site counts as a shop.
export function readableHit(label: LabelData, h: SearchHit, brandHint = ""): boolean {
  const text = hitText(h);
  if (isBlocked(h.url)) return false;
  // No brand, Inditex barcode: only the Inditex group's own shops are read.
  if (!brandHint && inditexCodes(label)) return !!inditexBrandForUrl(h.url);
  const brands = [label.brand, brandHint].filter(Boolean);
  const shop = isShoppingSite(h.url) || brands.some((b) => isBrandSite(h.url, b));
  if (!brands.length) return (hasEvidence(label, text) && hasClothingWord(text)) || shop;
  const named = hasEvidence(label, text) || brands.some((b) => brandInText(b, text));
  return named && (hasClothingWord(text) || shop);
}

// A search result that is a product listing on the brand's own site and
// names the item's garment type (title, snippet or address words).
export function brandSiteSameType(label: LabelData, h: SearchHit): boolean {
  const want = garmentType(label.sub_category);
  if (!label.brand || !want || !isBrandSite(h.url, label.brand)) return false;
  if (listingFromUrl(h.url, label.brand) !== true) return false;
  let path = "";
  try {
    path = new URL(h.url).pathname.replace(/[-_/.]+/g, " ");
  } catch {
    return false;
  }
  return garmentType(`${h.title} ${path}`) === want || garmentType(h.description) === want;
}

function mentionsModel(label: LabelData, h: SearchHit): boolean {
  return !!label.model_name && new RegExp(`(?<![A-Za-z0-9])${label.model_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i").test(hitText(h));
}

function rankHits(label: LabelData, hits: SearchHit[], seen: Set<string>): SearchHit[] {
  return hits
    .filter((h) => !isBlocked(h.url) && !pictureNotAllowed(h.url) && !seen.has(normalizeUrl(h.url)))
    .filter((h) => sourceKind(h.url, label.brand) !== "list")
    .map((h, i) => ({
      h,
      i,
      strong: hasEvidence(label, hitText(h)),
      model: mentionsModel(label, h),
      colour: colourScore(label.garment_colour, hitText(h)),
      rank: SOURCE_RANK[sourceKind(h.url, label.brand)],
    }))
    .sort(
      (a, b) =>
        Number(b.strong) - Number(a.strong) ||
        Number(b.model) - Number(a.model) ||
        b.colour - a.colour ||
        b.rank - a.rank ||
        a.i - b.i
    )
    .map((x) => x.h);
}

// Best colour match first (garment colour from the label photo).
export function orderByColour(label: LabelData, cands: Candidate[]): Candidate[] {
  const text = (c: Candidate) => `${c.colour} ${c.features.colour} ${c.name} ${c.url}`;
  return cands
    .map((c, i) => ({ c, i, s: colourScore(label.garment_colour, text(c)) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

function toCandidate(label: LabelData, hit: PageHit, ex: Extracted): Candidate {
  const j = judgeLevel(label, hit.page, ex, { redirectedProduct: hit.redirectedProduct });
  const url = hit.page.finalUrl || hit.page.url;
  return {
    url,
    domain: hostOf(url),
    kind: sourceKind(url, label.brand || ex.brand),
    level: j.level,
    reason: j.reason,
    evidence: j.evidence,
    stage: hit.stage,
    name: ex.product_name,
    brand: ex.brand,
    category: ex.category,
    sub_category: ex.sub_category,
    colour: ex.colour,
    department: ex.department,
    different_colour: differentColour(label.garment_colour, `${ex.colour} ${ex.features.colour}`),
    image_url: ex.main_image_url,
    proof_url: url,
    features: ex.features,
    type_differs_from_guess: !!j.type_differs_from_guess,
    references: ex.references,
    composition: ex.composition,
  };
}

// Two pages of the same product (same name and colour): keep the first.
function dedupeSame(cands: Candidate[]): Candidate[] {
  const key = (c: Candidate) => `${c.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${(c.colour || c.features.colour).toLowerCase().trim()}`;
  const seenKeys = new Set<string>();
  return cands.filter((c) => {
    const k = key(c);
    if (!c.name || seenKeys.has(k)) return !c.name;
    seenKeys.add(k);
    return true;
  });
}

// The user picks from at most this many candidates ("choose").
export const MAX_CHOICES = 3;

// Candidates ranked for the user: exact → other_colour → same_model →
// similar; within a level the best colour match first (garment colour from
// the label photo), then the better picture source. Two pages of the same
// product (same name and colour): the better ranked one is kept.
export function rankCandidates(label: LabelData, cands: Candidate[]): Candidate[] {
  const text = (c: Candidate) => `${c.colour} ${c.features.colour} ${c.name} ${c.url}`;
  const ranked = cands
    .map((c, i) => ({ c, i, s: colourScore(label.garment_colour, text(c)) }))
    .sort(
      (a, b) =>
        LEVEL_RANK[b.c.level] - LEVEL_RANK[a.c.level] ||
        b.s - a.s ||
        SOURCE_RANK[b.c.kind] - SOURCE_RANK[a.c.kind] ||
        a.i - b.i
    )
    .map((x) => x.c);
  return dedupeSame(ranked);
}

export function chooseReason(chosen: Candidate[], why = ""): string {
  return (
    `choose: ${chosen.length} candidates (${chosen.map((c) => c.level).join(", ")}), ranked exact → other_colour → ` +
    `same_model → similar, best colour first within a level${why ? "; " + why : ""}`
  );
}

export interface Selection {
  chosen: Candidate[];
  reason: string;
  // Two strong pages, one of them exact / other colour: the same item? The
  // compare call (model call 2) decides; `chosen` is the answer if it says no.
  comparePool: [Candidate, Candidate] | null;
}

// What the user is offered from the candidates that passed every rule.
//   * best is exact / other colour, alone among the strong pages → it alone;
//     with a second strong page → compare (skipped when the time is up);
//   * otherwise up to MAX_CHOICES candidates; two or more → "choose".
export function selectCandidates(label: LabelData, usable: Candidate[], timedOut: boolean): Selection {
  const ranked = rankCandidates(label, usable);
  const best = ranked[0];
  if (!best) return { chosen: [], reason: "no candidate passed the rules", comparePool: null };
  const top = ranked.slice(0, MAX_CHOICES);
  const why = timedOut ? "time budget used up" : "";
  if (best.level === "exact" || best.level === "other_colour") {
    const pool = ranked.filter((c) => STRONG.includes(c.level)).slice(0, 2);
    if (pool.length < 2) return { chosen: [best], reason: best.reason, comparePool: null };
    if (timedOut) return { chosen: top, reason: chooseReason(top, "time budget used up before the compare"), comparePool: null };
    return { chosen: top, reason: chooseReason(top, "compare found different items"), comparePool: [pool[0], pool[1]] };
  }
  if (top.length === 1) return { chosen: top, reason: best.reason + (why ? "; " + why : ""), comparePool: null };
  return { chosen: top, reason: chooseReason(top, why), comparePool: null };
}

function candidateFromCatalog(row: CatalogRow, level: MatchLevel, stage: Stage): Candidate {
  const url = row.source_url || "";
  return {
    url,
    domain: row.source || hostOf(url),
    kind: "other",
    level,
    reason: stage === "dup" ? "reused from the duplicate item" : "cache hit",
    evidence: "none",
    stage,
    name: row.name || "",
    brand: row.brand,
    category: "",
    sub_category: "",
    colour: row.color_name || "",
    department: "",
    different_colour: false,
    image_url: row.image_url || "",
    proof_url: row.proof_url || url,
    features: { neckline: "", sleeves: "", length: "", fabric: "", colour: "" },
    catalog_id: row.id,
  };
}

// ---------- suggestions (lookup_suggestions) ----------

// Levels a picture may be accepted at (Sharon 2026-12-15). "similar" is not
// offered at all.
export const PICTURE_LEVELS: readonly MatchLevel[] = ["exact", "other_colour", "same_model"];

export interface PictureSuggestion {
  image_url: string;
  source_url: string;
  proof_url: string | null;
  site: string;
  match_level: "exact" | "other_colour" | "same_model";
  catalog_id: string | null; // the shared catalog row it came from (removals are counted there)
}

const httpsUrl = (u: string) => /^https:\/\//i.test(u) && u.length <= 2000;

// The chosen candidates that may become the item's picture.
export function pictureSuggestionsFrom(chosen: Candidate[]): PictureSuggestion[] {
  const out: PictureSuggestion[] = [];
  const seen = new Set<string>();
  for (const c of chosen) {
    if (!PICTURE_LEVELS.includes(c.level)) continue;
    if (!c.image_url || !httpsUrl(c.image_url) || !httpsUrl(c.url)) continue;
    if (seen.has(c.image_url)) continue;
    seen.add(c.image_url);
    out.push({
      image_url: c.image_url,
      source_url: c.url,
      proof_url: c.proof_url && httpsUrl(c.proof_url) ? c.proof_url : null,
      site: (c.domain || "").slice(0, 120),
      match_level: c.level as PictureSuggestion["match_level"],
      catalog_id: c.catalog_id ?? null,
    });
  }
  return out;
}

// Replaces the item's pending suggestions with this lookup's. Pictures or a
// brand the person already accepted or removed are not offered again.
export async function storeSuggestions(
  admin: any,
  userId: string,
  itemId: string,
  pictures: PictureSuggestion[],
  brand: string
): Promise<void> {
  const { data: existing, error: readErr } = await admin
    .from("lookup_suggestions")
    .select("id, kind, value, image_url, status")
    .eq("item_id", itemId)
    .eq("user_id", userId);
  if (readErr) throw new Error("read failed: " + readErr.message);
  const decided = ((existing ?? []) as any[]).filter((r) => r.status !== "pending");
  const decidedImages = new Set(decided.filter((r) => r.kind === "picture").map((r) => r.image_url));
  const decidedBrands = new Set(decided.filter((r) => r.kind === "brand").map((r) => brandCompareKey(r.value)));

  const { error: delErr } = await admin
    .from("lookup_suggestions")
    .delete()
    .eq("item_id", itemId)
    .eq("user_id", userId)
    .eq("status", "pending");
  if (delErr) throw new Error("clear failed: " + delErr.message);

  const rows: Record<string, unknown>[] = pictures
    .filter((p) => !decidedImages.has(p.image_url))
    .map((p) => ({ item_id: itemId, user_id: userId, kind: "picture", ...p }));
  const b = brand.trim().slice(0, 80);
  if (b && !decidedBrands.has(brandCompareKey(b))) {
    rows.push({ item_id: itemId, user_id: userId, kind: "brand", value: b });
  }
  if (!rows.length) return;
  const { error: insErr } = await admin.from("lookup_suggestions").insert(rows);
  if (insErr) throw new Error("insert failed: " + insErr.message);
}

const pub = (c: Candidate, pilot: boolean) => ({
  level: c.level,
  name: c.name || null,
  source: c.domain,
  source_url: c.url,
  proof_url: c.proof_url,
  colour: c.colour || c.features.colour || null,
  different_colour: c.different_colour,
  type_differs_from_guess: !!c.type_differs_from_guess,
  department: c.department || null,
  // Web pictures stay off unless the user is in the pilot (lawyer pending).
  image_url: pilot ? c.image_url || null : null,
});

export async function runLookup(ctx: LookupContext): Promise<LookupOutcome> {
  const { admin, userDb, client, userId, item, pilot } = ctx;
  const budget = new Budget(ctx.now);
  const label = labelFromItem(item);
  const logs: LogRow[] = [];
  const linkChecks: { url: string; ok: boolean; status: number }[] = [];
  let stageFound: Stage = "none";
  let search2Needed = false;
  let search2Found = false;
  // Every search sent: query, results returned, credits the provider reported.
  const searches: { stage: string; query: string; results: number; credits_reported: number | null }[] = [];
  // No-brand Inditex label: the first strict match on an Inditex shop.
  let ixShop: { brand: string; url: string; type_hint: string } | null = null;
  let duplicates: DupMatch[] = [];
  let resultRow: Partial<LogRow> & { candidate: any } = { candidate: {} };
  let considered: Record<string, unknown>[] = [];
  let timedOut = false;
  let resultReason = "";
  let extractFailed = 0; // page-facts replies we could not use (our side)

  const tick = () => {
    if (budget.expired()) throw new LookupTimeout();
  };
  // Firecrawl failures (5xx / 408 / 400 / no answer) get their own log row so
  // the eval counts them apart from our own misses. `recovered` = the retry
  // read the page.
  const providerErrors: { url: string; stage: string; status: number; code: string; retried: boolean; recovered: boolean }[] = [];
  const noteProviderError = (p: PageRead, stage: string) => {
    const e = p.providerError;
    if (!e) return;
    const entry = { url: p.url, stage, status: e.status, code: e.code, retried: e.retried, retry_status: e.retryStatus ?? null, recovered: e.recovered };
    providerErrors.push({ url: p.url, stage, status: e.status, code: e.code, retried: e.retried, recovered: e.recovered });
    logs.push({ decode_method: "lookup:provider_error", search_query: p.url, candidate: entry, response_ms: 0, cost_usd: 0 });
  };
  const t0 = () => Date.now();

  const { error: startErr } = await admin
    .from("closet_items")
    .update({ review_status: "searching" })
    .eq("id", item.id)
    .eq("user_id", userId);
  if (startErr) throw new Error("could not mark the item as searching: " + startErr.message);

  try {
    // ---- 0. duplicate check (no cost)
    let s = t0();
    duplicates = await findDuplicates(userDb, {
      id: item.id,
      brand: item.brand,
      style_code: item.style_code,
      color_code: item.color_code,
      size: item.size,
      barcode: item.barcode,
    }, userId);
    let chosen: Candidate[] = [];
    if (duplicates.length) {
      logs.push({
        decode_method: "lookup:dup",
        candidate: { duplicate_of: duplicates.map((d) => d.id) },
        response_ms: Date.now() - s,
        cost_usd: 0,
      });
      const withMatch = duplicates.find((d) => d.catalog_id);
      if (withMatch) {
        const { data: row } = await admin.from("product_catalog").select("*").eq("id", withMatch.catalog_id).maybeSingle();
        if (row) {
          const lvl = (STRONG.includes(withMatch.match_level as MatchLevel) || withMatch.match_level === "similar"
            ? withMatch.match_level
            : await levelOfCatalogRow(admin, row.id)) as MatchLevel;
          chosen = [candidateFromCatalog(row, lvl, "dup")];
          stageFound = "dup";
        }
      }
    }

    // ---- nothing to look up: no code, no barcode, no brand + model name
    const q1 = buildSearch1Query(label);
    const directUrls = buildDirectUrls(label);
    const canSearch2 = !!(label.brand && label.model_name);
    if (!chosen.length && !q1 && !directUrls.length && !canSearch2) stageFound = "skip";

    // ---- 1. cache (no cost)
    if (!chosen.length && stageFound !== "skip") {
      tick();
      s = t0();
      const hit = await findInCache(admin, label);
      const row = hit?.row;
      if (hit && row?.image_url) {
        const lc = await checkImageLink(row.image_url, Math.min(4_000, budget.msLeft()));
        linkChecks.push({ url: row.image_url, ok: lc.ok, status: lc.status });
        if (lc.ok) {
          chosen = [candidateFromCatalog(row, hit.level, "cache")];
          stageFound = "cache";
          logs.push({ decode_method: "lookup:cache", candidate: { catalog_id: row.id }, response_ms: Date.now() - s, cost_usd: 0 });
        }
      }
    }

    if (!chosen.length && stageFound !== "skip") {
      const pages: PageHit[] = [];
      const seen = new Set<string>(); // normalized URLs already read
      const readTitles = new Set<string>(); // products already read
      const readAll: PageHit[] = []; // every product page read (for a timeout)
      const extracted = new Set<PageHit>();
      const pageOf = new Map<Candidate, PageRead>();
      let cands: Candidate[] = [];
      const keep = (h: PageHit): PageHit => {
        readAll.push(h);
        return h;
      };
      const quickExact = () => pages.some((p) => judgeLevel(label, p.page, null).level === "exact");

      // Read the chosen results (1 credit each). An LTK post is never a
      // candidate: a listed product matching brand + garment type + colour is
      // followed to its retailer page (1 credit), which becomes the candidate.
      const readHits = async (hits: SearchHit[], stage: Stage, brandHint = ""): Promise<PageHit[]> => {
        const got: PageHit[] = [];
        for (const h of hits) {
          if (stage === "read" && quickExact()) break;
          tick();
          const call = await readPage(h.url, budget);
          if (!call) break;
          noteProviderError(call.value, stage === "read" ? "search1" : stage);
          seen.add(normalizeUrl(h.url));
          const t = titleKey(h.title);
          if (t) readTitles.add(t);
          logs.push({
            decode_method: "lookup:read",
            search_query: h.url,
            candidate: { url: h.url, domain: hostOf(h.url), status: call.value.statusCode, stage: stage === "read" ? "search1" : stage },
            response_ms: call.ms,
            cost_usd: call.costUsd,
          });
          if (call.value.statusCode !== 200 || !call.value.markdown) continue;
          if (isLtkPost(call.value.finalUrl) || isLtkPost(h.url)) {
            const link = ltkProductLink(label, call.value.markdown, brandHint);
            const target = link ? normalizeUrl(link.url) : "";
            logs.push({
              decode_method: "lookup:ltk",
              search_query: h.url,
              candidate: { post: h.url, matched: link?.text ?? null, follow: target || null },
              response_ms: 0,
              cost_usd: 0,
            });
            if (!target || seen.has(target) || isBlocked(target) || isBlockedCountry(target)) continue;
            tick();
            const rc = await readPage(target, budget);
            if (!rc) break;
            noteProviderError(rc.value, "ltk");
            seen.add(target);
            logs.push({
              decode_method: "lookup:read",
              search_query: target,
              candidate: { url: target, domain: hostOf(target), status: rc.value.statusCode, stage: "ltk", from_post: h.url },
              response_ms: rc.ms,
              cost_usd: rc.costUsd,
            });
            if (rc.value.statusCode === 200 && rc.value.markdown) got.push(keep({ page: rc.value, stage: "ltk", redirectedProduct: false }));
            continue;
          }
          got.push(keep({ page: call.value, stage, redirectedProduct: false }));
        }
        return got;
      };

      // Facts from the pages read (one model call for up to 3 pages). A page
      // whose facts the reply did not give (cut off at max_tokens, unparseable
      // JSON, call failed) becomes no candidate at all: our own parse failure
      // never lowers a match level (Sharon 2026-12-03). It is logged as
      // extract_failed.
      const extractInto = async (hits: PageHit[]): Promise<Candidate[]> => {
        if (!hits.length) return [];
        tick();
        const run = await extractPages(client, hits.map((h) => h.page), budget);
        if (run) {
          logs.push({
            decode_method: "lookup:read",
            candidate: {
              extract: true,
              model: "claude-haiku-5-5",
              urls: hits.map((h) => h.page.url),
              ok: run.ok,
              stop_reason: run.stopReason,
              input_tokens: run.inputTokens,
              output_tokens: run.outputTokens,
            },
            response_ms: run.ms,
            cost_usd: run.costUsd,
          });
          const missing = hits.filter((h) => !run.byUrl.has(h.page.url));
          if (run.failed || missing.length) {
            extractFailed += 1;
            logs.push({
              decode_method: "lookup:extract_failed",
              candidate: {
                why: run.failed || "missing_pages",
                stop_reason: run.stopReason,
                output_tokens: run.outputTokens,
                urls: missing.map((h) => h.page.url),
              },
              response_ms: 0,
              cost_usd: 0,
            });
          }
        }
        const out: Candidate[] = [];
        for (const h of hits) {
          extracted.add(h);
          const facts = run ? run.byUrl.get(h.page.url) : fallbackExtract(h.page); // no call left: facts from the read
          if (!facts) continue;
          const c = toCandidate(label, h, facts);
          pageOf.set(c, h.page);
          out.push(c);
        }
        return out;
      };

      // Every search goes through here: results from a blocked country
      // (blocked-countries.ts) are dropped before anything else sees them.
      // total = results the API returned; blocked = dropped domains (logged).
      const searchAllowed = async (query: string) => {
        const call = await searchWeb(query, budget);
        if (!call) return null;
        const { kept, blocked } = dropBlockedCountry(call.value);
        return { ...call, value: kept, total: call.value.length, blocked };
      };

      try {
        // ---- 2. direct brand route (1 credit per address)
        for (const url of directUrls) {
          tick();
          const call = await readPage(url, budget);
          if (!call) break;
          noteProviderError(call.value, "direct");
          const p = call.value;
          seen.add(normalizeUrl(url));
          logs.push({
            decode_method: "lookup:direct",
            search_query: url,
            candidate: { url, domain: hostOf(url), status: p.statusCode, final_url: p.finalUrl, refused: p.refused },
            response_ms: call.ms,
            cost_usd: call.costUsd,
          });
          if (p.statusCode === 404 || p.statusCode === 410) break; // discontinued: go on
          if (p.refused || p.statusCode !== 200) break; // never retry a refusal
          const product = looksLikeInditexProduct(p.finalUrl) || hasEvidence(label, p.markdown);
          if (product) {
            pages.push(keep({ page: p, stage: "direct", redirectedProduct: true }));
            break;
          }
          // 200 but not a product page (e.g. redirected home): next market.
        }

        // ---- 3. search 1 (2 credits). Brand + code with 0 results: once
        //         more with the code alone, if a search and a page read still fit.
        // ---- 3i. no brand + Inditex barcode (Sharon 2026-12-12): ONE open-web
        //         search for both written forms of the code. Only results with
        //         the strict model + fabric match are read; no retry, no
        //         search 2. A strict match on an Inditex shop gives the brand
        //         suggestion and a type hint even if its page cannot be read.
        const ix = inditexCodes(label);
        if (ix && !quickExact() && q1) {
          tick();
          const call = await searchAllowed(q1);
          if (call) {
            const ok = inditexReadableHits(ix, call.value, seen);
            ixShop = inditexShopHint(ix, ok);
            searches.push({ stage: "search1", query: q1, results: call.total, credits_reported: call.reportedCredits ?? null });
            logs.push({
              decode_method: "lookup:search1",
              search_query: q1,
              candidate: {
                results: call.total,
                blocked_country: call.blocked,
                passed_strict: ok.length,
                kept: ok.slice(0, 5).map((h) => h.url),
                inditex_shop: ixShop ? { brand: ixShop.brand, url: ixShop.url } : null,
                credits_reported: call.reportedCredits ?? null,
              },
              response_ms: call.ms,
              cost_usd: call.costUsd,
            });
            const got = await readHits(pickDistinct(ok, 2, seen, readTitles), "read");
            // The page itself must pass the strict match too (near-miss pages
            // are dropped, also from the timeout fallback list).
            const pass = got.filter((p) => inditexStrictMatch(ix, p.page.finalUrl || p.page.url, p.page.markdown));
            for (const p of got) {
              if (pass.includes(p)) continue;
              const i = readAll.indexOf(p);
              if (i >= 0) readAll.splice(i, 1);
            }
            pages.push(...pass);
          }
        }

        let hits1: SearchHit[] = [];
        if (!ix && !quickExact() && q1) {
          tick();
          const call = await searchAllowed(q1);
          if (call) {
            hits1 = rankHits(label, call.value, seen);
            searches.push({ stage: "search1", query: q1, results: call.total, credits_reported: call.reportedCredits ?? null });
            logs.push({
              decode_method: "lookup:search1",
              search_query: q1,
              candidate: { results: call.total, blocked_country: call.blocked, kept: hits1.slice(0, 5).map((h) => h.url), credits_reported: call.reportedCredits ?? null },
              response_ms: call.ms,
              cost_usd: call.costUsd,
            });
          }
          const retry = search1Retry(label);
          if (call && call.value.length === 0 && retry && retry !== q1) {
            if (budget.credits + CREDITS_SEARCH_10 + CREDITS_PAGE_READ > MAX_CREDITS_PER_ITEM) {
              if (!budget.capHit) budget.capHit = "credits";
            } else {
              tick();
              const again = await searchAllowed(retry);
              if (again) {
                hits1 = rankHits(label, again.value, seen);
                searches.push({ stage: "search1_retry", query: retry, results: again.total, credits_reported: again.reportedCredits ?? null });
                logs.push({
                  decode_method: "lookup:search1",
                  search_query: retry,
                  candidate: { retry_of: q1, results: again.total, blocked_country: again.blocked, kept: hits1.slice(0, 5).map((h) => h.url), credits_reported: again.reportedCredits ?? null },
                  response_ms: again.ms,
                  cost_usd: again.costUsd,
                });
              }
            }
          }
        }

        // ---- 4. read up to 2 candidate pages (1 credit each). Only results
        //         whose title or snippet holds the code, barcode or brand.
        const readable1 = hits1.filter((h) => readableHit(label, h));
        const strong = readable1.filter((h) => hasEvidence(label, hitText(h)));
        // A model-name search reads the best brand hits (model name and colour
        // first). A code search without the code in any hit reads only the
        // best product listing on the brand's own site with the same garment
        // type (1 credit, Sharon 2026-12-01), before search 2. Its snippet
        // need not name the brand: the brand's own site is enough.
        const toRead = strong.length
          ? pickDistinct(strong, 2, seen, readTitles)
          : search1ByModelName(label)
            ? pickDistinct(readable1, 2, seen, readTitles)
            : pickDistinct(hits1.filter((h) => brandSiteSameType(label, h)), 1, seen, readTitles);
        const viaRule9 = !strong.length && !search1ByModelName(label);
        pages.push(...(await readHits(toRead, viaRule9 ? "rule9" : "read")));

        // ---- extract facts from the pages read so far (model call 1)
        cands = await extractInto(pages);

        // ---- 5. search 2 (only if no exact / other colour yet, and a search
        //         plus one page read still fit the budget)
        if (!ix && !cands.some((c) => c.level === "exact" || c.level === "other_colour")) {
          search2Needed = true;
          const hint = cands.filter((c) => STRONG.includes(c.level)).sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level])[0];
          const q2 = buildSearch2Query(label, { brand: hint?.brand, productName: hint?.name });
          if (q2 && q2 !== q1) {
            if (budget.credits + CREDITS_SEARCH_10 + CREDITS_PAGE_READ > MAX_CREDITS_PER_ITEM) {
              if (!budget.capHit) budget.capHit = "credits";
            } else {
              tick();
              const call = await searchAllowed(q2);
              if (call) {
                const hits2 = rankHits(label, call.value, seen);
                searches.push({ stage: "search2", query: q2, results: call.total, credits_reported: call.reportedCredits ?? null });
                logs.push({
                  decode_method: "lookup:search2",
                  search_query: q2,
                  candidate: { results: call.total, blocked_country: call.blocked, kept: hits2.slice(0, 5).map((h) => h.url), credits_reported: call.reportedCredits ?? null },
                  response_ms: call.ms,
                  cost_usd: call.costUsd,
                });
                // Read the best 1–2 readable results (a second one only if the
                // credits allow), so two similar products can be offered.
                const readable2 = pickDistinct(hits2.filter((h) => readableHit(label, h, hint?.brand)), 2, seen, readTitles);
                const got = await readHits(readable2, "search2", hint?.brand ?? "");
                if (got.length) {
                  const more = await extractInto(got);
                  search2Found = more.some((c) => c.level !== "none");
                  cands = cands.concat(more);
                }
              }
            }
          }
        }

        // ---- colour variants on the brand's own site: the option closest to
        //      the garment colour is read (1 credit) for its picture; no close
        //      option → the page's colour stays, flagged different_colour.
        for (const c of cands) {
          if (c.level === "none") continue;
          const page = pageOf.get(c);
          if (!page || !isBrandSite(c.url, label.brand || c.brand)) continue;
          const pick = pickColourVariant(label.garment_colour, `${c.colour} ${c.features.colour}`, colourOptions(page));
          if (pick.kind === "no_options" || pick.kind === "page_colour") continue;
          if (pick.kind === "none_close") {
            c.different_colour = true;
            c.reason += "; no colour option close to the item";
            continue;
          }
          const target = normalizeUrl(pick.option.url);
          if (seen.has(target)) continue;
          if (budget.credits + CREDITS_PAGE_READ > MAX_CREDITS_PER_ITEM || budget.msLeft() < 4_000) {
            logs.push({
              decode_method: "lookup:variant",
              search_query: target,
              candidate: { page: c.url, colour: pick.option.name, read: false, why: "no credit or time left" },
              response_ms: 0,
              cost_usd: 0,
            });
            continue;
          }
          tick();
          const rc = await readPage(target, budget);
          if (!rc) continue;
          noteProviderError(rc.value, "variant");
          seen.add(target);
          const image = rc.value.statusCode === 200 && !rc.value.refused ? verifiedImage("", rc.value) : "";
          logs.push({
            decode_method: "lookup:variant",
            search_query: target,
            candidate: { page: c.url, colour: pick.option.name, status: rc.value.statusCode, picture: !!image },
            response_ms: rc.ms,
            cost_usd: rc.costUsd,
          });
          if (!image) continue; // no picture for the option: the page's colour stays
          c.url = normalizeUrl(rc.value.finalUrl || target);
          c.domain = hostOf(c.url);
          c.colour = pick.option.name;
          c.features = { ...c.features, colour: pick.option.name };
          c.image_url = image;
          c.different_colour = false;
          c.reason += `; colour option "${pick.option.name}" selected`;
          // proof_url stays the page where the evidence was found.
        }
      } catch (e) {
        if (!(e instanceof LookupTimeout)) throw e;
        // Time is up: pages read but not yet extracted are judged from what
        // was read (title, og image, URL) without a model call.
        timedOut = true;
        budget.capHit = "time";
        for (const h of readAll) {
          if (extracted.has(h)) continue;
          const c = toCandidate(label, h, fallbackExtract(h.page));
          pageOf.set(c, h.page);
          cands.push(c);
        }
      }

      // ---- 7. picture link check (free); drop failed candidates. After a
      //         timeout each check gets at most 1.5 s.
      const withPicture = cands.filter((c) => c.level !== "none" && c.image_url);
      const checkMs = timedOut ? 1_500 : Math.max(1_000, Math.min(4_000, budget.msLeft()));
      const checks = await Promise.all(withPicture.map((c) => checkImageLink(c.image_url, checkMs)));
      const usable: Candidate[] = [];
      withPicture.forEach((c, i) => {
        linkChecks.push({ url: c.image_url, ok: checks[i].ok, status: checks[i].status });
        if (checks[i].ok) usable.push(c);
      });

      // ---- 6. what the user is offered: exact alone, or up to 3 candidates
      //         ranked exact → other_colour → same_model → similar, best
      //         colour first within a level (Sharon 2026-12-01). An exact
      //         match with a second strong page: same item? (model call 2)
      const sel = selectCandidates(label, usable, timedOut);
      chosen = sel.chosen;
      resultReason = sel.reason;
      if (sel.comparePool) {
        const [a, b] = sel.comparePool;
        try {
          tick();
          const cmp = await compareCandidates(client, a, b, budget, label.garment_colour);
          if (cmp) {
            logs.push({
              decode_method: "lookup:compare",
              candidate: { a: a.url, b: b.url, same: cmp.same, differences: cmp.differences },
              response_ms: cmp.ms,
              cost_usd: cmp.costUsd,
            });
            if (cmp.same === true) {
              chosen = [mergeSame(a, b)];
              resultReason = chosen[0].reason;
              stageFound = "compare";
            }
          } else {
            resultReason = chooseReason(chosen, "no model call left to compare");
          }
        } catch (e) {
          if (!(e instanceof LookupTimeout)) throw e;
          timedOut = true;
          budget.capHit = "time";
          resultReason = chooseReason(chosen, "time budget used up before the compare");
        }
      }

      // Every candidate considered, with why it was kept or dropped (logged).
      const offered = new Set(chosen.flatMap((c) => [c.url, c.proof_url]));
      considered = cands.map((c) => ({
        url: c.url,
        name: c.name,
        level: c.level,
        reason: c.reason,
        type: c.sub_category || c.category,
        colour: c.colour || c.features.colour,
        department: c.department,
        different_colour: c.different_colour,
        type_differs_from_guess: !!c.type_differs_from_guess,
        evidence: c.evidence,
        page_code: (c.references ?? []).join(" / "),
        composition: c.composition ?? "",
        kept: usable.includes(c),
        dropped:
          c.level === "none"
            ? c.reason
            : !c.image_url
              ? "no picture on the page"
              : !usable.includes(c)
                ? "picture link failed"
                : offered.has(c.url) || offered.has(c.proof_url)
                  ? ""
                  : `not in the top ${MAX_CHOICES} / same product as another`,
      }));

      if (chosen.length && stageFound === "none") stageFound = chosen[0].stage;
    }

    // Time up with no candidate that passed the rules: 202, item stays 'searching'.
    if (timedOut && !chosen.length) throw new LookupTimeout();

    // ---- results (service key)
    const level: MatchLevel = chosen.length ? chosen.reduce((m, c) => (LEVEL_RANK[c.level] > LEVEL_RANK[m] ? c.level : m), "none" as MatchLevel) : "none";
    const single = chosen.length === 1 ? chosen[0] : null;
    const reviewStatus = reviewStatusFor(
      level,
      chosen.length,
      duplicates.length > 0,
      !!(item.category || single?.category),
      chosen.some((c) => c.type_differs_from_guess)
    );

    let catalogId: string | null = single?.catalog_id ?? null;
    // Only a strict match (exact, barcode or reference found on the page) is
    // written to the shared catalog. A page flagged type_differs_from_guess
    // is never cached.
    const verifiedBy = single ? catalogVerification(single) : null;
    if (single && !catalogId && verifiedBy && !single.type_differs_from_guess && label.style_code && (label.brand || single.brand)) {
      catalogId = await upsertCatalog(admin, {
        brand: label.brand || single.brand,
        style_code: label.style_code,
        color_code: label.color_code || null,
        color_name: label.color_code ? null : label.colors[0] || null,
        barcode: label.barcode || null,
        name: single.name || null,
        source: single.domain,
        source_url: single.url,
        proof_url: single.proof_url || single.url,
        image_url: single.image_url,
        verified_by: verifiedBy,
      });
      if (catalogId) single.catalog_id = catalogId;
    }

    // No brand on the label, Inditex barcode: brand is only ever suggested.
    const inferredInditex = !!inditexCodes(label);
    const changes = single
      ? single.stage !== "dup" && single.stage !== "cache"
        ? changesFor(item, single, inferredInditex)
        : {}
      : chooseChanges(item, chosen);
    // Never written here: the app shows it and saves it only on the person's tap.
    // An Inditex shop strict match suggests its brand even when its page could
    // not be read (404, timeout); its title/snippet is a type hint only.
    const suggestedBrand =
      (single ? brandSuggestion(item, single, inferredInditex) : "") ||
      (inferredInditex && ixShop && brandCompareKey(ixShop.brand) !== brandCompareKey(realBrand(item.brand)) ? ixShop.brand : "");
    const typeHint = inferredInditex && ixShop ? ixShop.type_hint : "";
    const update: Record<string, unknown> = {
      match_level: level,
      match_confidence: CONFIDENCE[level],
      review_status: reviewStatus,
      ...changes,
    };
    if (catalogId) update.catalog_id = catalogId;
    const { error: upErr } = await admin.from("closet_items").update(update).eq("id", item.id).eq("user_id", userId);
    if (upErr) throw new Error("item update failed: " + upErr.message);

    // Suggestions waiting for the person (pictures: exact / other colour /
    // same model only; brand: "Found: X. Use it?"). A failure here never
    // fails the lookup.
    try {
      await storeSuggestions(admin, userId, item.id, pictureSuggestionsFrom(chosen), suggestedBrand);
    } catch (e: any) {
      console.error("lookup suggestions not stored:", e?.message || e);
    }

    resultRow = {
      candidate_catalog_id: catalogId,
      confidence: CONFIDENCE[level],
      candidate: {
        url: single?.url ?? null,
        domain: single?.domain ?? null,
        level,
        reason:
          stageFound === "skip"
            ? "no code, barcode or model name to look up"
            : resultReason || single?.reason || "no usable candidate",
        timed_out: timedOut,
        candidates: chosen.map((c) => ({
          url: c.url,
          name: c.name,
          stage: c.stage,
          colour: c.colour || c.features.colour,
          level: c.level,
          evidence: c.evidence,
          reason: c.reason,
          type: c.sub_category || c.category,
          department: c.department,
          different_colour: c.different_colour,
          type_differs_from_guess: !!c.type_differs_from_guess,
          page_code: (c.references ?? []).join(" / "),
          composition: c.composition ?? "",
          image_url: c.image_url,
          proof_url: c.proof_url,
        })),
        review_status: reviewStatus,
        changes,
        brand_suggestion: suggestedBrand || null,
        type_hint: typeHint || null,
        considered,
      },
    };

    return {
      httpStatus: 200,
      body: {
        item_id: item.id,
        review_status: reviewStatus,
        match_level: level,
        match_confidence: CONFIDENCE[level],
        duplicate_of: duplicates.map((d) => d.id),
        candidates: chosen.map((c) => pub(c, pilot)),
        changes,
        brand_suggestion: suggestedBrand || null,
        type_hint: typeHint || null,
        lookup: {
          stage_found: stageFound,
          credits_used: budget.credits,
          model_calls: budget.modelCalls,
          cap_hit: budget.capHit,
          searches,
        },
      },
    };
  } catch (e) {
    if (e instanceof LookupTimeout) {
      // No candidate passed the rules before the time ran out.
      budget.capHit = "time";
      resultRow = { candidate: { level: null, timed_out: true, reason: "time budget used up before any candidate passed the rules" } };
      return { httpStatus: 202, body: { item_id: item.id, review_status: "searching", retry: true } };
    }
    resultRow = { candidate: { level: null, error: String((e as any)?.message ?? e).slice(0, 300) } };
    throw e;
  } finally {
    // Cost log: one row per paid step + one final row (also on timeout/error).
    const totalCost = budget.costUsd;
    const final: LogRow = {
      decode_method: "lookup:result",
      candidate_catalog_id: resultRow.candidate_catalog_id ?? null,
      confidence: resultRow.confidence ?? null,
      response_ms: budget.elapsedMs(),
      cost_usd: 0, // costs are on the step rows
      credits: budget.credits,
      candidate: {
        ...resultRow.candidate,
        stage_found: stageFound,
        credits_used: budget.credits,
        model_calls: budget.modelCalls,
        model_input_tokens: budget.inputTokens,
        model_output_tokens: budget.outputTokens,
        provider_errors: providerErrors,
        // a read that failed even after the retry (or was not retried)
        provider_error_unrecovered: providerErrors.filter((e) => !e.recovered).length,
        extract_failed: extractFailed,
        cap_hit: budget.capHit,
        search2_needed: search2Needed,
        search2_found: search2Found,
        // the step whose page each offered candidate came from (eval report)
        found_by: (resultRow.candidate?.candidates ?? []).map((c: any) => c.stage),
        link_check: linkChecks,
        duplicate_of: duplicates.map((d) => d.id),
        total_cost_usd: Number(totalCost.toFixed(6)),
        usd_per_credit: FIRECRAWL_USD_PER_CREDIT,
      },
    };
    const rows = [...logs, final].map((r) => ({
      user_id: userId,
      item_id: item.id,
      brand: label.brand || null,
      decoded_fields: label,
      decode_ok: true,
      decode_method: r.decode_method,
      search_query: r.search_query ?? null,
      candidate_catalog_id: r.candidate_catalog_id ?? null,
      candidate: r.candidate ?? null,
      confidence: r.confidence ?? null,
      response_ms: Math.round(r.response_ms),
      cost_usd: Number(r.cost_usd.toFixed(6)),
      credits: Math.max(0, Math.min(1000, Math.round(r.credits ?? 0))),
    }));
    const { error } = await admin.from("match_attempts").insert(rows);
    if (error) console.error("match_attempts lookup log failed:", error.message);
  }
}
