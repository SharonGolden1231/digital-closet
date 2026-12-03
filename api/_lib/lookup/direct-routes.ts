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
