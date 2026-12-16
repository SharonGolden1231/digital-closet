// Brand aliases, for brand MATCHING only: label brand vs page brand, brand
// named in a search snippet, brand's own site. Never used to build a search
// query and never written to an item. Kept in code (no file read at run time,
// so nothing extra has to be bundled with the function).

import { brandCompareKey } from "../../../shared/brandNormalize.js";

// Each group lists every spelling of one brand (added by Sharon 2026-12-01).
export const BRAND_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["AEO", "American Eagle", "American Eagle Outfitters"],
  ["A|X", "Armani Exchange", "AX Armani Exchange"],
  ["Babaton", "Aritzia"],
];

// Brand name in its compare form (shared/brandNormalize.ts): legal and
// country words removed, company names mapped to the brand, then letters and
// digits only: "PULL & BEAR ESPAÑA S.A." → "pullbear". A brand the person
// typed is stored as typed and compared in this form.
export function brandKey(brand: string): string {
  return brandCompareKey(brand);
}

const GROUP_KEYS: string[][] = BRAND_ALIAS_GROUPS.map((g) => g.map(brandKey).filter(Boolean));

// Every key the brand is known by (its own key first). Unknown brand → itself.
export function brandKeys(brand: string): string[] {
  const own = brandKey(brand);
  if (!own) return [];
  const out = [own];
  for (const keys of GROUP_KEYS) {
    if (keys.includes(own)) for (const k of keys) if (!out.includes(k)) out.push(k);
  }
  return out;
}

// Same brand by alias: some key of one name equals some key of the other.
export function aliasMatch(a: string, b: string): boolean {
  const ka = brandKeys(a);
  const kb = new Set(brandKeys(b));
  return ka.some((k) => kb.has(k));
}

export const ALIAS_GROUP_COUNT = BRAND_ALIAS_GROUPS.length;
