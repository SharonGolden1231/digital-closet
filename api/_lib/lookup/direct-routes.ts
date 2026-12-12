// Direct brand routes (Brief B section 2 step 2). Only brands whose URL
// pattern is verified, and only when the brand is printed on the label.
//   Oysho:         /x-l{SECTION}{MODEL}{FABRIC}?colorId={COLOUR}
//                  SECTION = first digit of the 14-digit barcode (verified:
//                  /es/x-l36280226?colorId=200 redirects to the current page)
//   Massimo Dutti: /x-l0{MODEL}{FABRIC}?colorId={COLOUR}
//   Pull&Bear:     /x-l0{MODEL}{FABRIC}?colorId={COLOUR}
// Home market (es) first, then us. 404 / 410 = discontinued.

import { gtinCheckDigitValid } from "../label-checks.js";
import { brandKey } from "./blocked.js";
import type { LabelData } from "./pipeline.js";

type Route = { host: string; needsSection: boolean };

const ROUTES: Record<string, Route> = {
  oysho: { host: "www.oysho.com", needsSection: true },
  massimodutti: { host: "www.massimodutti.com", needsSection: false },
  pullbear: { host: "www.pullandbear.com", needsSection: false },
  pullandbear: { host: "www.pullandbear.com", needsSection: false },
};

export const MARKETS = ["es", "us"] as const;

export function routeForBrand(brand: string): Route | null {
  return ROUTES[brandKey(brand)] ?? null;
}

// MODEL (4 digits) and FABRIC (3 digits) from "6280/226" or "6280 226".
export function modelAndFabric(styleCode: string): { model: string; fabric: string } | null {
  const m = styleCode.trim().match(/^(\d{4})\s*[/\s.\-]?\s*(\d{3})$/);
  return m ? { model: m[1], fabric: m[2] } : null;
}

// The Inditex 14-digit barcode: SECTION(1) MODEL(4) FABRIC(3) COLOUR(3)
// SIZE(2) CHECK(1). Used only when its digits agree with the style code.
function barcodeParts(barcode: string): { section: string; model: string; fabric: string; colour: string } | null {
  if (!/^\d{14}$/.test(barcode) || !gtinCheckDigitValid(barcode)) return null;
  return {
    section: barcode[0],
    model: barcode.slice(1, 5),
    fabric: barcode.slice(5, 8),
    colour: barcode.slice(8, 11),
  };
}

// ---------- Inditex group without a printed brand (Sharon 2026-12-12) ----------
// A label with no brand but a valid 14-digit Inditex barcode (check digit OK,
// and its MODEL/FABRIC equal to the style code when one is printed) belongs to
// the Inditex group. The brand itself is unknown: search only within the
// group's own shop sites, and a brand found there is only ever a suggestion.
export const INDITEX_SITES: Record<string, string> = {
  "zara.com": "Zara",
  "massimodutti.com": "Massimo Dutti",
  "pullandbear.com": "Pull&Bear",
  "bershka.com": "Bershka",
  "stradivarius.com": "Stradivarius",
  "oysho.com": "Oysho",
  "zarahome.com": "Zara Home",
  "lefties.com": "Lefties",
};

export type InditexCodes = { section: string; model: string; fabric: string; colour: string };

export function inditexCodes(label: LabelData): InditexCodes | null {
  if (label.brand) return null;
  const bc = label.barcode ? barcodeParts(label.barcode) : null;
  if (!bc) return null;
  if (label.style_code) {
    const mf = modelAndFabric(label.style_code);
    if (!mf || mf.model !== bc.model || mf.fabric !== bc.fabric) return null; // codes disagree: never guess
  }
  return { section: bc.section, model: bc.model, fabric: bc.fabric, colour: bc.colour };
}

// The code as it appears in Inditex product addresses: section digit (0 on
// most labels; Oysho uses the barcode's first digit) + MODEL + FABRIC,
// e.g. "06688555" (massimodutti.com/...-l06688555, zara.com/...-p06688555.html).
export function inditexUrlCode(c: InditexCodes): string {
  return `${c.section}${c.model}${c.fabric}`;
}

// Strict match (Sharon 2026-12-12): BOTH model and fabric exactly. Address
// with l/p + section-or-0 + MMMMFFF, or "MMMM/FFF" in the text. Same model
// with another fabric (6688/588 for 6688/555) is no match.
export function inditexStrictMatch(c: InditexCodes, url: string, text: string): boolean {
  const mf = `${c.model}${c.fabric}`;
  const prefixes = Array.from(new Set(["0", c.section]));
  const urlRe = new RegExp(`[lp](?:${prefixes.join("|")})${mf}(?!\\d)`, "i");
  if (urlRe.test(url)) return true;
  const textRe = new RegExp(`(?<!\\d)${c.model}\\s*/\\s*${c.fabric}(?!\\d)`);
  return textRe.test(text);
}

// The Inditex brand whose shop a URL is on ("" = not an Inditex shop).
export function inditexBrandForUrl(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
  for (const [domain, brand] of Object.entries(INDITEX_SITES)) {
    if (host === domain || host.endsWith("." + domain)) return brand;
  }
  return "";
}

// The one search for such a label: open web, either written form of the code.
// No site: restriction: site: + a code returned 0 results in every format
// tested, while this query found the massimodutti.com l0MMMMFFF pages first
// (Sharon 2026-12-12).
export function inditexSearchQuery(label: LabelData): string | null {
  const c = inditexCodes(label);
  if (!c) return null;
  return `"${c.model}/${c.fabric}" OR "${inditexUrlCode(c)}"`;
}

// First search result on an Inditex shop that passes the strict match: its
// shop gives the brand suggestion even when reading the page fails (404,
// timeout), and its title (max 100 characters) a garment-type hint. The hint
// is shown only; it never changes the item's type. Results from a blocked
// country are already dropped (blocked-countries.ts), so a blocked first
// market leaves the next allowed one first.
export function inditexShopHint(
  c: InditexCodes,
  hits: { url: string; title: string; description: string }[]
): { brand: string; url: string; type_hint: string } | null {
  for (const h of hits) {
    const brand = inditexBrandForUrl(h.url);
    if (!brand || !inditexStrictMatch(c, h.url, `${h.title}\n${h.description}`)) continue;
    const type_hint = h.title.replace(/\s+/g, " ").trim().slice(0, 100);
    return { brand, url: h.url, type_hint };
  }
  return null;
}

// Product addresses to try, in order (es, then us). Empty when the brand is
// not printed, has no verified route, or the codes are incomplete.
export function buildDirectUrls(label: LabelData): string[] {
  if (!label.brand) return [];
  const route = routeForBrand(label.brand);
  if (!route) return [];
  const mf = modelAndFabric(label.style_code);
  const bc = label.barcode ? barcodeParts(label.barcode) : null;
  if (mf && bc && (bc.model !== mf.model || bc.fabric !== mf.fabric)) return []; // codes disagree: never guess
  const model = mf?.model ?? bc?.model;
  const fabric = mf?.fabric ?? bc?.fabric;
  if (!model || !fabric) return [];
  let prefix = "0";
  if (route.needsSection) {
    if (!bc) return []; // the section digit only comes from the barcode
    prefix = bc.section;
  }
  const colour = /^\d{3}$/.test(label.color_code) ? label.color_code : bc?.colour ?? "";
  const query = colour ? `?colorId=${colour}` : "";
  return MARKETS.map((m) => `https://${route.host}/${m}/x-l${prefix}${model}${fabric}${query}`);
}

// Product page addresses on these sites carry "l" + 8 digits (l31216226).
export function looksLikeInditexProduct(url: string): boolean {
  try {
    return /l\d{8}(?:\D|$)/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
