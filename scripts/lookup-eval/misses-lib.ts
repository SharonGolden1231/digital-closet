// Row building for scripts/lookup-eval/misses.ts, kept free of database and
// file access so it can be unit-tested with synthetic log rows.

export const MISS_HEADER = [
  "date", "item_id", "brand", "style_code", "barcode", "garment_type", "garment_colour",
  "our_level", "our_best_url", "page_code", "name_match", "composition_label", "composition_page",
  "google_found", "google_url", "renumbered", "notes",
] as const;
export type MissRecord = Record<(typeof MISS_HEADER)[number], string>;

// The level shown in the misses list, or null when the row is not a miss
// (exact / other_colour / same_model alone) or has no result (timed out).
export function missLevel(row: any): string | null {
  const c = row?.candidate ?? {};
  const level = typeof c.level === "string" ? c.level : "";
  if (!level) return null;
  if (c.review_status === "choose") return `choose (${level})`;
  return level === "none" || level === "similar" ? level : null;
}

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const tight = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

// The best candidate: the result's own URL, else the first offered one, with
// whatever the log recorded about that page.
export function bestCandidate(c: any): any {
  const first = list(c?.candidates)[0] ?? null;
  const url = c?.url || first?.url || "";
  const seen = list(c?.considered).find((x: any) => x?.url === url) ?? null;
  return { url, ...(seen ?? {}), ...(first ?? {}) };
}

// A page "shows our code" when it was judged on the reference / barcode, or
// lists a reference equal to our style code (separators ignored).
export function showsOurCode(p: any, styleCode: string): boolean {
  if (["reference", "model_number", "barcode"].includes(p?.evidence)) return true;
  const code = tight(styleCode);
  return !!code && String(p?.page_code ?? "").split(" / ").some((r) => tight(r) === code);
}

// yes / no: the best candidate's name equals the name on a page of the same
// lookup that shows our code. "" when the log has no page references (rows
// written before 2026-12-03) or the candidate has no name.
export function nameMatch(c: any, best: any, styleCode: string): string {
  const name = norm(best?.name);
  const pages = [...list(c?.considered), ...list(c?.candidates)];
  if (!name || !pages.some((p) => p && typeof p === "object" && "page_code" in p)) return "";
  return pages.some((p) => showsOurCode(p, styleCode) && norm(p.name) === name) ? "yes" : "no";
}

// One CSV record. Never reads user_id or photos (they are not in the input).
export function missRecord(row: any, level: string, labelComposition = ""): MissRecord {
  const d = row?.decoded_fields ?? {};
  const c = row?.candidate ?? {};
  const best = bestCandidate(c);
  return {
    date: String(row?.created_at ?? "").slice(0, 10),
    item_id: row?.item_id ?? "",
    brand: row?.brand ?? d.brand ?? "",
    style_code: d.style_code ?? "",
    barcode: d.barcode ?? "",
    garment_type: d.sub_category || d.category || "",
    garment_colour: d.garment_colour ?? "",
    our_level: level,
    our_best_url: best.url ?? "",
    page_code: best.page_code ?? "",
    name_match: nameMatch(c, best, d.style_code ?? ""),
    composition_label: d.composition || labelComposition || "",
    composition_page: best.composition ?? "",
    google_found: "", // exact / other_colour / same_model / none (manual)
    google_url: "", // manual
    renumbered: "", // manual check
    notes: "", // manual
  };
}

export function csvCell(v: unknown): string {
  const s = String(v ?? "").replace(/\r?\n/g, " ").trim();
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(r: MissRecord): string {
  return MISS_HEADER.map((k) => csvCell(r[k])).join(",");
}
