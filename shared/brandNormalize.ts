// Brand normalization (Sharon 2026-12-15), shared by the app and the server:
// Tag Scan, label-read and Camera (classify-item) normalize what the AI read;
// the lookup compares every brand (also one the person typed) in this form.
// A brand the person types is STORED as typed and only COMPARED normalized.
//
//   "PULL & BEAR ESPAÑA S.A."            → "Pull&Bear"
//   "Industria de Diseño Textil, S.A."  → no brand, inditex: true
//   "ITX" / "ITX MERKEN B.V."            → no brand, inditex: true
//
// The Inditex group name never becomes a brand: its codes do not say which
// Inditex brand it is, so the brand is left empty and the lookup's Inditex
// route finds the shop (brand offered as "Found: X. Use it?").

export interface NormalizedBrand {
  brand: string; // "" = no brand
  inditex: boolean; // the label names the Inditex group, not a brand
  changed: boolean; // brand differs from the input (trimmed)
}

// Letters and digits only, lower case, accents removed: "PULL & BEAR" → "pullbear".
export function brandLetters(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "")
    .replace(/[^a-z0-9]/g, "");
}

// Legal-form and country words removed from the END of a company name, one
// at a time ("PULL & BEAR ESPAÑA S.A." → "PULL & BEAR"). Compared as letters.
const TRAILING_WORDS = new Set([
  // legal forms
  "sa", "sau", "sl", "slu", "sas", "sarl", "spa", "srl", "bv", "nv", "ag",
  "gmbh", "kg", "ltd", "limited", "inc", "incorporated", "llc", "plc", "corp",
  "corporation", "co", "company", "ab", "as", "oy", "sro", "pty", "pte", "bvba",
  // countries named after a group company
  "espana", "spain", "iberia", "usa", "us", "uk", "france", "italia", "italy",
  "deutschland", "germany", "portugal", "mexico", "nederland", "netherlands",
  "europe", "international", "group", "trading", "retail",
]);

// Company or legal names that are not the brand on the label (key = letters
// after the trailing words are removed).
const KNOWN: Record<string, string> = {
  pullbear: "Pull&Bear",
  zara: "Zara",
  zarahome: "Zara Home",
  bershka: "Bershka",
  bershkabsk: "Bershka",
  bsk: "Bershka",
  stradivarius: "Stradivarius",
  massimodutti: "Massimo Dutti",
  oysho: "Oysho",
  lefties: "Lefties",
  puntofa: "Mango",
  mango: "Mango",
  hennesmauritz: "H&M",
  hmhennesmauritz: "H&M",
  hm: "H&M",
};

// The Inditex group (never a brand).
const INDITEX_GROUP = new Set([
  "itx",
  "inditex",
  "itxmerken",
  "industriadedisenotextil",
  "grupoinditex",
]);

function isNoBrand(value: string): boolean {
  const l = value.trim().toLowerCase();
  return l === "" || l === "unknown" || l === "n/a" || l === "none" || l === "null";
}

// Removes trailing legal/country words and punctuation, keeping the original
// spelling of what is left. Never removes the last remaining word.
function stripTrailing(value: string): string {
  let words = value.replace(/\s+/g, " ").trim().split(" ");
  for (;;) {
    if (words.length <= 1) break;
    const last = brandLetters(words[words.length - 1]);
    if (last === "") {
      words = words.slice(0, -1); // a lone "," "." "-" "&"
      continue;
    }
    // "S. A." → the last two pieces together are a legal form.
    if (words.length > 2) {
      const two = brandLetters(words[words.length - 2] + words[words.length - 1]);
      if (two.length <= 4 && TRAILING_WORDS.has(two) && brandLetters(words[words.length - 2]).length === 1) {
        words = words.slice(0, -2);
        continue;
      }
    }
    if (TRAILING_WORDS.has(last)) {
      words = words.slice(0, -1);
      continue;
    }
    break;
  }
  return words.join(" ").replace(/[\s,.;:\-–]+$/, "").trim();
}

export function normalizeBrand(raw: string | null | undefined): NormalizedBrand {
  const input = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  // "Unknown", "N/A" and empty: no brand. Not reported as a change (every
  // caller already treats these as no brand).
  if (isNoBrand(input)) return { brand: "", inditex: false, changed: false };

  const stripped = stripTrailing(input);
  const key = brandLetters(stripped);
  if (INDITEX_GROUP.has(key) || key.startsWith("industriadedisenotextil")) {
    return { brand: "", inditex: true, changed: true };
  }
  const known = KNOWN[key];
  const brand = known || stripped || input;
  return { brand, inditex: false, changed: brand !== input };
}

// The form two brands are compared in: "PULL & BEAR ESPAÑA S.A." and
// "pull&bear" both give "pullbear". "" for no brand or the Inditex group.
export function brandCompareKey(raw: string | null | undefined): string {
  return brandLetters(normalizeBrand(raw).brand);
}
