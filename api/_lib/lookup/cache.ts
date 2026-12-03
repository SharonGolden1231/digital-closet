// Shared reference → picture cache (Brief B section 2 step 1 and section 3),
// no cost. product_catalog is server-only (service key).
// Lookup order: barcode, then lower(brand) + style_code + color_code, then
// lower(brand) + style_code + color_name when the label has no colour code.
// product_catalog has no match-level column, so the level of a cached row is
// taken from the latest 'lookup:result' log row that pointed to it
// (same_model when none is found).

import type { MatchLevel } from "./pipeline.js";
import type { LabelData } from "./pipeline.js";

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
}

const COLS = "id, brand, style_code, color_code, color_name, barcode, name, source, source_url, proof_url, image_url, retrieved_at";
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

export async function findInCache(admin: any, label: LabelData): Promise<CatalogRow | null> {
  if (label.barcode) {
    const row = await first(admin.from("product_catalog").select(COLS).eq("barcode", label.barcode).not("image_url", "is", null));
    if (row) return row;
  }
  if (!label.brand || !label.style_code) return null;
  const base = () =>
    admin
      .from("product_catalog")
      .select(COLS)
      .ilike("brand", likeExact(label.brand))
      .eq("style_code", label.style_code)
      .not("image_url", "is", null);
  if (label.color_code) return first(base().eq("color_code", label.color_code));
  const colour = label.colors[0];
  if (colour) {
    const row = await first(base().is("color_code", null).ilike("color_name", likeExact(colour)));
    if (row) return row;
  }
  return first(base().is("color_code", null).is("color_name", null));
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
}

// Insert or update by the catalog identity (lower(brand), style_code,
// color_code, lower(color_name)). The unique index is on expressions, so the
// row is looked up first; a lost race (23505) is resolved by updating.
// Image files are never stored: only addresses. image_licensed stays false.
export async function upsertCatalog(admin: any, w: CatalogWrite): Promise<string | null> {
  const row = { ...w, image_licensed: false, retrieved_at: new Date().toISOString() };
  const findExisting = async (): Promise<string | null> => {
    let q = admin.from("product_catalog").select("id").ilike("brand", likeExact(w.brand));
    q = w.style_code ? q.eq("style_code", w.style_code) : q.is("style_code", null);
    q = w.color_code ? q.eq("color_code", w.color_code) : q.is("color_code", null);
    q = w.color_name ? q.ilike("color_name", likeExact(w.color_name)) : q.is("color_name", null);
    const { data, error } = await q.limit(1);
    if (error) throw new Error("catalog lookup failed: " + error.message);
    return data?.[0]?.id ?? null;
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
