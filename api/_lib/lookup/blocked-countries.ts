// Search results from these countries are dropped before anything else
// happens: never read, never a picture, never a brand suggestion or type hint
// (Sharon 2026-12-12). Checked on our side only: the search query itself is not
// changed (no excludeDomains, no -site:).
//
// US-embargoed (Cuba, Iran, North Korea, Syria) + Russia, Belarus
export const BLOCKED_COUNTRY_CODES = ["ir", "cu", "kp", "sy", "ru", "by"] as const;

const HOST_TLD = new RegExp(`\\.(${BLOCKED_COUNTRY_CODES.join("|")})$`, "i");
// A shop's market segment at the start of the path: /ir/, /ru/ (zara.com/ru/...).
const PATH_MARKET = new RegExp(`^/(${BLOCKED_COUNTRY_CODES.join("|")})(/|$)`, "i");

// True when the result's host ends in a blocked country domain, or its path
// starts with a blocked market segment. Unparseable addresses are blocked too.
export function isBlockedCountry(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  return HOST_TLD.test(u.hostname.replace(/\.$/, "")) || PATH_MARKET.test(u.pathname);
}

// Splits search results into the ones that may be used and the domains of
// the dropped ones (for the log: domain only, each once).
export function dropBlockedCountry<T extends { url: string }>(hits: T[]): { kept: T[]; blocked: string[] } {
  const kept: T[] = [];
  const blocked: string[] = [];
  for (const h of hits) {
    if (!isBlockedCountry(h.url)) {
      kept.push(h);
      continue;
    }
    let host = "";
    try {
      host = new URL(h.url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      host = "(invalid url)";
    }
    if (!blocked.includes(host)) blocked.push(host);
  }
  return { kept, blocked };
}
