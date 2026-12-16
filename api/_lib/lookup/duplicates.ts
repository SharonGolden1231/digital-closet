// Duplicate check (Brief B section 2 step 0), no cost. Same user, live items,
// other than this item. Detected, never blocked (Sharon's rule).
//   Key 1: barcode (only a barcode that passes the GTIN check digit).
//   Key 2: lower(brand) + style_code + color_code + size. Brand and style
//          code must be present; colour code and size compare as equal when
//          both are empty. Same reference in two sizes or two colours is NOT
//          a duplicate.
// Runs with the user's own token, so RLS limits it to the caller's closet.

import { realBrand } from "../closet.js";
import { gtinCheckDigitValid } from "../label-checks.js";

export interface DupFields {
  id: string;
  brand: string | null;
  style_code: string | null;
  color_code: string | null;
  size: string | null;
  barcode: string | null;
}

export interface DupMatch extends DupFields {
  catalog_id: string | null;
  match_level: string | null;
}

const t = (v: string | null | undefined) => (v ?? "").trim();
const same = (a: string | null | undefined, b: string | null | undefined) => t(a) === t(b);

export function validBarcode(b: string | null | undefined): string {
  const v = t(b);
  return /^\d{8,14}$/.test(v) && gtinCheckDigitValid(v) ? v : "";
}

export function sameBarcode(a: DupFields, b: DupFields): boolean {
  const x = validBarcode(a.barcode);
  return !!x && x === validBarcode(b.barcode);
}

export function sameReference(a: DupFields, b: DupFields): boolean {
  // "Unknown" is the no-brand placeholder: two such items never share a brand.
  if (!realBrand(a.brand) || !t(a.style_code)) return false;
  return (
    realBrand(a.brand).toLowerCase() === realBrand(b.brand).toLowerCase() &&
    same(a.style_code, b.style_code) &&
    same(a.color_code, b.color_code) &&
    same(a.size, b.size)
  );
}

export function isDuplicate(a: DupFields, b: DupFields): boolean {
  return a.id !== b.id && (sameBarcode(a, b) || sameReference(a, b));
}

const COLS = "id, brand, style_code, color_code, size, barcode, catalog_id, match_level";

// `db` is a user-token Supabase client (RLS) or, for the automatic lookup,
// the service client: every query is also pinned to `userId`, so another
// user's items are never seen either way. Returns matching items (may be empty).
export async function findDuplicates(db: any, item: DupFields, userId: string): Promise<DupMatch[]> {
  const found = new Map<string, DupMatch>();
  const bc = validBarcode(item.barcode);
  if (bc) {
    const { data, error } = await db
      .from("closet_items")
      .select(COLS)
      .eq("barcode", bc)
      .eq("user_id", userId)
      .is("deleted_at", null)
      .neq("id", item.id)
      .limit(20);
    if (error) throw new Error("duplicate check (barcode) failed: " + error.message);
    for (const r of data ?? []) found.set(r.id, r);
  }
  if (realBrand(item.brand) && t(item.style_code)) {
    // ilike on the brand without wildcards = case-insensitive equality; the
    // exact rule is applied again in code below.
    const brandPattern = realBrand(item.brand).replace(/[\\%_]/g, (c) => "\\" + c);
    const { data, error } = await db
      .from("closet_items")
      .select(COLS)
      .eq("style_code", t(item.style_code))
      .ilike("brand", brandPattern)
      .eq("user_id", userId)
      .is("deleted_at", null)
      .neq("id", item.id)
      .limit(50);
    if (error) throw new Error("duplicate check (reference) failed: " + error.message);
    for (const r of data ?? []) found.set(r.id, r);
  }
  return [...found.values()].filter((r) => isDuplicate(item, r));
}
