// Shared reference → picture cache (Brief B section 2 step 1 and section 3),
// no cost. product_catalog is server-only (service key).
// Lookup order: barcode, then brand + style_code + color_code, then brand +
// style_code + color_name when the label has no colour code. Brands are
// compared in normalized form ("PULL & BEAR" = "Pull&Bear").
// Only verified rows are written and served (verified_by: the barcode or the
// reference was found on the source page, an exact match). A cache hit is an
// exact match only by barcode or colour code; found by colour name alone, or
// a row without any colour, it is served as same model. Checked before any search; a hit costs no credit.
// product_catalog holds no user id and no user photo (server only).

import type { MatchLevel } from "./pipeline.js";
import type { LabelData } from "./pipeline.js";
import { brandCompareKey } from "../../../shared/brandNormalize.js";

export interface CatalogRow {
  id: string;
  brand: string;
  style_code: string | null;
  color_code: string | null;
  color_name: string | null;
  barcode: string | null;
  name: string | null;
  source: string | null;
  source_url: string | null;
  proof_url: string | null;
  image_url: string | null;
  retrieved_at: string | null;
  verified_by?: string | null;
}

const COLS = "id, brand, style_code, color_code, color_name, barcode, name, source, source_url, proof_url, image_url, retrieved_at, verified_by";
const LEVELS: MatchLevel[] = ["exact", "other_colour", "same_model", "similar", "none"];

const likeExact = (v: string) => v.replace(/[\\%_]/g, (c) => "\\" + c);

async function first(q: any): Promise<CatalogRow | null> {
  const { data, error } = await q.limit(1);
  if (error) throw new Error("catalog lookup failed: " + error.message);
  return (data && data[0]) || null;
}

export async function levelOfCatalogRow(admin: any, catalogId: string): Promise<MatchLevel> {
  const { data } = await admin
    .from("match_attempts")
    .select("candidate")
    .eq("candidate_catalog_id", catalogId)
    .eq("decode_method", "lookup:result")
    .order("created_at", { ascending: false })
    .limit(1);
  const level = data?.[0]?.candidate?.level;
  return LEVELS.includes(level) && level !== "none" && level !== "similar" ? level : "same_model";
}

export interface CacheHit {
  row: CatalogRow;
  level: MatchLevel;
}

// Picks the row for this label from rows of the same style code (pure).
export function pickCatalogRow(rows: CatalogRow[], label: LabelData): CacheHit | null {
  const key = brandCompareKey(label.brand);
  if (!key || !label.style_code) return null;
  const same = rows.filter(
    (r) => r.verified_by && r.image_url && r.style_code === label.style_code && brandCompareKey(r.brand) === key
  );
  const lc = (v: string | null | undefined) => String(v ?? "").trim().toLowerCase();
  if (label.color_code) {
    const row = same.find((r) => r.color_code === label.color_code);
    return row ? { row, level: "exact" } : null;
  }
  const colour = lc(label.colors[0]);
  if (colour) {
    // Found only by colour name (no colour code, no barcode): same model.
    const row = same.find((r) => !r.color_code && lc(r.color_name) === colour);
    if (row) return { row, level: "same_model" };
  }
  const row = same.find((r) => !r.color_code && !r.color_name);
  return row ? { row, level: "same_model" } : null;
}

export async function findInCache(admin: any, label: LabelData): Promise<CacheHit | null> {
  if (label.barcode) {
    const row = await first(
      admin.from("product_catalog").select(COLS).eq("barcode", label.barcode).not("image_url", "is", null).not("verified_by", "is", null)
    );
    if (row) return { row, level: "exact" };
  }
  if (!label.brand || !label.style_code) return null;
  const { data, error } = await admin
    .from("product_catalog")
    .select(COLS)
    .eq("style_code", label.style_code)
    .not("image_url", "is", null)
    .not("verified_by", "is", null)
    .limit(50);
  if (error) throw new Error("catalog lookup failed: " + error.message);
  return pickCatalogRow((data ?? []) as CatalogRow[], label);
}

// Only a strict match goes into the shared catalog: an exact match whose
// barcode or reference was found on the page. Other colour, same model and
// similar never do, and a person accepting a suggestion never writes it.
export function catalogVerification(c: { level: MatchLevel; evidence: string }): "barcode" | "reference" | null {
  if (c.level !== "exact") return null;
  return c.evidence === "barcode" || c.evidence === "reference" ? c.evidence : null;
}

export interface CatalogWrite {
  brand: string;
  style_code: string | null;
  color_code: string | null;
  color_name: string | null;
  barcode: string | null;
  name: string | null;
  source: string;
  source_url: string;
  proof_url: string | null;
  image_url: string;
  verified_by: "barcode" | "reference";
}

// Insert or update by the catalog identity (lower(brand), style_code,
// color_code, lower(color_name)). The unique index is on expressions, so the
// row is looked up first; a lost race (23505) is resolved by updating.
// Image files are never stored: only addresses. image_licensed stays false.
export async function upsertCatalog(admin: any, w: CatalogWrite): Promise<string | null> {
  const row = { ...w, image_licensed: false, retrieved_at: new Date().toISOString() };
  const findExisting = async (): Promise<string | null> => {
    let q = admin.from("product_catalog").select("id, brand");
    q = w.style_code ? q.eq("style_code", w.style_code) : q.is("style_code", null);
    q = w.color_code ? q.eq("color_code", w.color_code) : q.is("color_code", null);
    q = w.color_name ? q.ilike("color_name", likeExact(w.color_name)) : q.is("color_name", null);
    const { data, error } = await q.limit(50);
    if (error) throw new Error("catalog lookup failed: " + error.message);
    const key = brandCompareKey(w.brand);
    return ((data ?? []) as { id: string; brand: string }[]).find((r) => brandCompareKey(r.brand) === key)?.id ?? null;
  };
  const update = async (id: string) => {
    const { error } = await admin.from("product_catalog").update(row).eq("id", id);
    if (error) throw new Error("catalog update failed: " + error.message);
    return id;
  };
  const existing = await findExisting();
  if (existing) return update(existing);
  const ins = await admin.from("product_catalog").insert(row).select("id").single();
  if (!ins.error) return ins.data.id;
  if (ins.error.code === "23505") {
    const again = await findExisting();
    if (again) return update(again);
  }
  throw new Error("catalog insert failed: " + ins.error.message);
}
