// Which web results the lookup may use (Brief B section 2 step 3,
// docs/design/batch-upload.md "Lookup rules").
//   * Blocked: any .ir domain, torob.com; videos (tiktok.com, youtube.com,
//     instagram.com/reel). Dropped before anything is read.
//   * Other Instagram / Facebook pages are never a picture source either, so
//     they are not read.
//   * Single-listing pages (one product) are preferred over list/category pages.

import { brandKey, brandKeys } from "./brand-aliases.js";

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function onDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith("." + domain);
}

export function isBlocked(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true; // not a usable link
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return true;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const path = u.pathname.toLowerCase();
  if (host.endsWith(".ir")) return true;
  if (onDomain(host, "torob.com")) return true;
  if (onDomain(host, "tiktok.com")) return true;
  if (onDomain(host, "youtube.com") || onDomain(host, "youtu.be")) return true;
  if (onDomain(host, "instagram.com") && /^\/(reel|reels)\//.test(path)) return true;
  // Government and university sites never sell clothes (Sharon 2026-11-30).
  if (/\.(gov|edu|mil)(\.[a-z]{2})?$/.test(host) || /\.(gob|govt|ac)\.[a-z]{2}$/.test(host)) return true;
  // Trade-data, customs and company-registry pages are never candidates
  // (Sharon 2026-12-01).
  if (TRADE_DATA.some((d) => onDomain(host, d))) return true;
  if (TRADE_PATH.test(path)) return true;
  return false;
}

const TRADE_DATA = [
  "tradedata.pro", "importgenius.com", "panjiva.com", "volza.com", "importyeti.com", "zauba.com", "zaubacorp.com",
  "seair.co.in", "trademo.com", "52wmb.com", "exportgenius.in", "infodriveindia.com", "importkey.com",
  "eximpedia.app", "tradeindata.com", "exportimportdata.in", "customsinfo.com", "opencorporates.com",
  "dnb.com", "bizapedia.com", "companieshouse.gov.uk", "find-and-update.company-information.service.gov.uk",
  "recordsdb.com",
];
const TRADE_PATH = /(import|export)[-_]?data|trade[-_]?data|bill[-_]?of[-_]?lading|customs[-_]?(data|records)|shipment[-_]?records|company[-_]?registry/i;

// Known shopping / resale sites. With no brand on the label, a search result
// on one of these may be read even without a clothing word in its snippet.
const SHOPPING = [
  "amazon", "ebay", "poshmark.com", "depop.com", "vinted", "mercari.com", "thredup.com", "therealreal.com",
  "vestiairecollective.com", "grailed.com", "etsy.com", "farfetch.com", "ssense.com", "net-a-porter.com",
  "mytheresa.com", "matchesfashion.com", "asos.com", "zalando", "nordstrom.com", "revolve.com", "lyst",
  "modesens.com", "shopstyle", "editorialist.com", "trendyol.com", "hepsiburada.com", "aboutyou",
  "boozt.com", "zara.com", "massimodutti.com", "pullandbear.com", "oysho.com", "bershka.com",
  "stradivarius.com", "mango.com", "hm.com", "uniqlo.com", "aritzia.com", "reiss.com", "next.co.uk",
  "johnlewis.com", "selfridges.com", "harrods.com", "bloomingdales.com", "macys.com", "saksfifthavenue.com",
  "neimanmarcus.com", "shopbop.com", "anthropologie.com", "urbanoutfitters.com", "boutiquelevestiaire.com",
  "kleinanzeigen.de", "wallapop.com", "tradesy.com", "rebag.com", "hardlyeverwornit.com",
];

export function isShoppingSite(url: string): boolean {
  const host = hostOf(url);
  return SHOPPING.some((d) => (d.includes(".") ? onDomain(host, d) : host.split(".").includes(d)));
}

// Social pages: at most a reference, never a picture source (not read).
export function pictureNotAllowed(url: string): boolean {
  const host = hostOf(url);
  return onDomain(host, "instagram.com") || onDomain(host, "facebook.com");
}

export { brandKey };

// True when the host looks like the brand's own site (aritzia.com for
// "Aritzia" or its alias "Babaton", reiss.com for "REISS", pullandbear.com
// for "Pull & Bear").
export function isBrandSite(url: string, brand: string): boolean {
  if (!brand) return false;
  const host = hostOf(url).replace(/[^a-z0-9]/g, "");
  const andKey = brandKey(brand.replace(/&/g, " and "));
  const keys = brandKeys(brand).filter((k, i) => (i === 0 ? k.length >= 3 : k.length >= 5));
  return keys.some((k) => host.includes(k)) || (andKey.length >= 3 && andKey !== brandKey(brand) && host.includes(andKey));
}

// ---------- URLs ----------
// Tracking parameters dropped before a page is read (each page read once).
const TRACKING = /^(utm_.*|srsltid|gclid|gbraid|wbraid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl|igshid|si|spm|scid|cmpid|ref|ref_|mkevt|mkcid|mkrid|campid|toolid|customid|_trkparms|_trksid|amdata|epik|rsid|_branch_match_id|_branch_referrer)$/i;

export function normalizeUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.toString().replace(/\?$/, "");
}

// LTK (shopltk.com) posts show several products: never a picture source and
// never a single listing; only used to confirm a product and follow its link.
export function isLtkPost(url: string): boolean {
  const host = hostOf(url);
  return (onDomain(host, "shopltk.com") || onDomain(host, "liketoknow.it")) && /\/explore\/[^/]+\/posts?\//i.test(safePath(url));
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

// Product page paths on brand and shop sites.
const PRODUCT_PATH =
  /\/(product|products|produit|produits|produkt|producto|prodotto|p|dp|item|items|itm|listing|pin|shop\/p)\/[^/]+|[-_/]p\d{4,}|[-/]l\d{8}(\/|$)|\.html?$|\/\d{6,}\/?$/i;

// Single product listing from the URL alone, for known sites (Sharon
// 2026-12-01): true / false, or null = unknown site (the page read decides).
export function listingFromUrl(url: string, brand: string): boolean | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (isLtkPost(url) || isBlocked(url)) return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.toLowerCase();
  const known = [...AGGREGATOR, ...RESALE].filter((r) =>
    r.domain.includes(".") ? onDomain(host, r.domain) : host.split(".").includes(r.domain)
  );
  if (known.length) return known.some((r) => r.path.test(path));
  if ((brand && isBrandSite(url, brand)) || isShoppingSite(url)) {
    if (PRODUCT_PATH.test(path)) return true;
    if (LIST_PAGE.test(path + u.search.toLowerCase())) return false;
    // "/", "/women-sweaters/", "/sale": one short segment without digits is
    // a home or category page.
    const segs = path.split("/").filter(Boolean);
    if (segs.length <= 1 && !/\d/.test(path)) return false;
  }
  return null;
}

const AGGREGATOR = [
  { domain: "modesens.com", path: /^\/product\// },
  { domain: "lyst.com", path: /\/(clothing|shoes|bags|accessories)\/[^/]+-\d+\/?$|^\/[a-z-]+\/[^/]+\/?$/ },
];
const RESALE = [
  { domain: "ebay", path: /^\/itm\// },
  { domain: "poshmark.com", path: /^\/listing\// },
  { domain: "vinted", path: /^\/items\// },
  { domain: "pinterest", path: /^\/pin\// },
];

function matchesListing(url: URL, list: { domain: string; path: RegExp }[]): boolean {
  const host = url.hostname.toLowerCase();
  return list.some((r) =>
    (r.domain.includes(".") ? onDomain(host.replace(/^www\./, ""), r.domain) : host.split(".").includes(r.domain)) &&
    r.path.test(url.pathname.toLowerCase())
  );
}

// List / category / search pages: lots of products, no single picture.
const LIST_PAGE = /\/(search|s|c|category|categories|collections?|shop|sale|women|men|new-in|catalog)(\/|$)|[?&](q|query|search|k)=/;

export type SourceKind = "brand" | "aggregator" | "resale" | "other" | "list";

export function sourceKind(url: string, brand: string): SourceKind {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "list";
  }
  if (matchesListing(u, AGGREGATOR)) return "aggregator";
  if (matchesListing(u, RESALE)) return "resale";
  const pathAndQuery = (u.pathname + u.search).toLowerCase();
  if (brand && isBrandSite(url, brand)) return LIST_PAGE.test(pathAndQuery) && !/\d{5,}/.test(pathAndQuery) ? "list" : "brand";
  return LIST_PAGE.test(pathAndQuery) ? "list" : "other";
}

// Higher = better picture source: brand site > aggregator > resale > other.
export const SOURCE_RANK: Record<SourceKind, number> = {
  brand: 4,
  aggregator: 3,
  resale: 2,
  other: 1,
  list: 0,
};
