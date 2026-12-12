// Firecrawl calls for the reference lookup (Brief B section 2 steps 2–5).
// Only two kinds of call, both plain:
//   * search: 10 results, titles/descriptions only (2 credits)
//   * page read: markdown only (1 credit)
// Never JSON / question / highlight formats, never stealth or proxy options
// (proxy is pinned to "basic"), never a retry after a refusal.
// FIRECRAWL_API_KEY is read from the environment and never logged.

import {
  Budget,
  CREDITS_PAGE_READ,
  CREDITS_SEARCH_10,
  MAX_CREDITS_PER_ITEM,
  stepTimeoutMs,
} from "./budget.js";
import { productCode } from "./extract.js";
import { inditexSearchQuery } from "./direct-routes.js";
import type { LabelData } from "./pipeline.js";

const API = "https://api.firecrawl.dev/v2";
const SEARCH_TIMEOUT_MS = 9_000;
const READ_TIMEOUT_MS = 10_000;

export interface SearchHit {
  url: string;
  title: string;
  description: string;
}

export interface PageRead {
  url: string; // the address asked for
  finalUrl: string; // where it ended up after redirects
  statusCode: number; // 0 = no answer (refused, blocked or failed)
  markdown: string;
  title: string;
  ogImage: string;
  refused: boolean; // the SITE refused (401/403/429); never retried
  // Firecrawl itself failed (5xx, 408, 400, or no answer): not our miss.
  // Retried once after 1 s when the time budget allows.
  providerError?: { status: number; code: string; retried: boolean; retryStatus?: number; recovered: boolean };
}

// Firecrawl answers that are the provider's failure, not the page's or ours
// (eval 2026-12-03: eBay 500 SCRAPE_ALL_ENGINES_FAILED, Oysho 408 / 400).
// 0 = no answer (network error or our fetch timeout).
export function isProviderError(status: number): boolean {
  return status === 0 || status === 400 || status === 408 || status >= 500;
}

export const PROVIDER_RETRY_DELAY_MS = 1_000;
// A retry is only worth it with time for the wait plus a short read.
export const PROVIDER_RETRY_MIN_MS = PROVIDER_RETRY_DELAY_MS + 4_000;

export interface PaidCall<T> {
  value: T;
  credits: number;
  costUsd: number;
  ms: number;
  // Credits as reported by the provider's answer; null = not reported (the
  // planned amount is then charged to the budget).
  reportedCredits?: number | null;
}

async function firecrawlPost(path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: any }> {
  const key = String(process.env.FIRECRAWL_API_KEY ?? "").trim();
  if (!key) throw new Error("FIRECRAWL_API_KEY is not set");
  const resp = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let json: any = null;
  try {
    json = await resp.json();
  } catch {
    json = null;
  }
  return { status: resp.status, json };
}

function creditsCharged(json: any, planned: number): number {
  const n = Number(json?.creditsUsed ?? json?.data?.metadata?.creditsUsed);
  return Number.isFinite(n) && n >= 0 ? n : planned;
}

// Search, 10 results. Returns null when the budget refuses the call.
// A failed call still counts its planned credits (conservative).
export async function searchWeb(query: string, budget: Budget): Promise<PaidCall<SearchHit[]> | null> {
  if (!budget.canSpendCredits(CREDITS_SEARCH_10)) return null;
  const started = Date.now();
  let hits: SearchHit[] = [];
  let charged = CREDITS_SEARCH_10;
  let reported: number | null = null;
  try {
    const { status, json } = await firecrawlPost(
      "/search",
      {
        query,
        limit: 10,
        sources: [{ type: "web" }],
        highlights: false,
        domainTools: false,
        ignoreInvalidURLs: true,
        timeout: stepTimeoutMs(budget, SEARCH_TIMEOUT_MS),
      },
      stepTimeoutMs(budget, SEARCH_TIMEOUT_MS + 1_000)
    );
    charged = creditsCharged(json, CREDITS_SEARCH_10);
    const r = Number(json?.creditsUsed ?? json?.data?.metadata?.creditsUsed);
    reported = Number.isFinite(r) && r >= 0 ? r : null;
    if (status === 200 && json?.success !== false) {
      const web = Array.isArray(json?.data?.web) ? json.data.web : Array.isArray(json?.data) ? json.data : [];
      hits = web
        .map((r: any) => ({
          url: String(r?.url ?? ""),
          title: String(r?.title ?? "").slice(0, 300),
          description: String(r?.description ?? "").slice(0, 600),
        }))
        .filter((h: SearchHit) => /^https?:\/\//i.test(h.url));
    } else {
      console.error("Lookup search failed:", status, json?.code ?? "");
    }
  } catch (e: any) {
    if (e?.name === "LookupTimeout") throw e;
    console.error("Lookup search error:", e?.name ?? "error");
  }
  const costUsd = budget.addCredits(charged);
  return { value: hits, credits: charged, costUsd, ms: Date.now() - started, reportedCredits: reported };
}

// One plain page read (markdown). Returns null when the budget refuses it.
// A provider failure (5xx, 408, 400, no answer) is tried once more after 1 s
// if the time budget and a credit allow; otherwise the caller moves on to the
// next candidate. Either way the page carries `providerError` for the log.
export async function readPage(url: string, budget: Budget): Promise<PaidCall<PageRead> | null> {
  const first = await readPageOnce(url, budget);
  if (!first) return null;
  const http = first.httpStatus;
  if (!isProviderError(http)) return first.call;
  const err = { status: http, code: first.code, retried: false, recovered: false };
  first.call.value.providerError = err;
  if (budget.msLeft() < PROVIDER_RETRY_MIN_MS || budget.credits + CREDITS_PAGE_READ > MAX_CREDITS_PER_ITEM) {
    return first.call;
  }
  await new Promise((r) => setTimeout(r, PROVIDER_RETRY_DELAY_MS));
  const second = await readPageOnce(url, budget);
  if (!second) return first.call;
  const recovered = !isProviderError(second.httpStatus);
  second.call.value.providerError = { ...err, retried: true, retryStatus: second.httpStatus, recovered };
  return {
    value: second.call.value,
    credits: first.call.credits + second.call.credits,
    costUsd: first.call.costUsd + second.call.costUsd,
    ms: first.call.ms + PROVIDER_RETRY_DELAY_MS + second.call.ms,
  };
}

async function readPageOnce(
  url: string,
  budget: Budget
): Promise<{ call: PaidCall<PageRead>; httpStatus: number; code: string } | null> {
  if (!budget.canSpendCredits(CREDITS_PAGE_READ)) return null;
  const started = Date.now();
  const page: PageRead = { url, finalUrl: url, statusCode: 0, markdown: "", title: "", ogImage: "", refused: true };
  let charged = CREDITS_PAGE_READ;
  let httpStatus = 0;
  let code = "";
  let lastJson: any = null;
  try {
    const { status, json } = await firecrawlPost(
      "/scrape",
      {
        url,
        formats: ["markdown"],
        onlyMainContent: true,
        proxy: "basic",
        blockAds: true,
        removeBase64Images: true,
        timeout: stepTimeoutMs(budget, READ_TIMEOUT_MS),
      },
      stepTimeoutMs(budget, READ_TIMEOUT_MS + 1_000)
    );
    httpStatus = status;
    lastJson = json;
    code = String(json?.code ?? "").slice(0, 60);
    charged = creditsCharged(json, CREDITS_PAGE_READ);
    const md = json?.data?.metadata ?? {};
    if (status === 200 && json?.success !== false && json?.data) {
      page.statusCode = Number(md.statusCode) || 200;
      page.markdown = String(json.data.markdown ?? "").slice(0, 60_000);
      page.title = String(md.title ?? md.ogTitle ?? "").slice(0, 300);
      const og = Array.isArray(md.ogImage) ? md.ogImage[0] : md.ogImage ?? md["og:image"];
      page.ogImage = typeof og === "string" ? og : "";
      page.finalUrl = String(md.url ?? md.sourceURL ?? url);
      page.refused = page.statusCode === 401 || page.statusCode === 403 || page.statusCode === 429;
    } else {
      console.error("Lookup page read failed:", status, json?.code ?? "");
    }
  } catch (e: any) {
    if (e?.name === "LookupTimeout") throw e;
    code = String(e?.name ?? "error").slice(0, 60);
    console.error("Lookup page read error:", e?.name ?? "error");
  }
  if (isProviderError(httpStatus)) {
    page.refused = false; // Firecrawl failed, not the site
    // Firecrawl does not bill a read that returned no document (docs
    // "When credits are charged"; account check 2026-12-03: 400 and failed
    // reads left the balance unchanged). So a 5xx / 408 / 400 answer counts
    // only what Firecrawl reports, else 0, and does not use up the cap. No
    // answer at all (our own timeout) still counts: the job may have run.
    if (httpStatus !== 0) {
      const reported = Number(lastJson?.creditsUsed ?? lastJson?.data?.metadata?.creditsUsed);
      charged = Number.isFinite(reported) && reported >= 0 ? reported : 0;
    }
  }
  const costUsd = budget.addCredits(charged);
  return { call: { value: page, credits: charged, costUsd, ms: Date.now() - started }, httpStatus, code };
}

// ---------- queries ----------

// A style code made only of short digit groups ("3 7 312") finds calculators
// and addresses, never clothes: it is never searched on its own.
export function onlyShortDigitGroups(code: string): boolean {
  const t = code.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return t.length > 0 && t.every((x) => /^\d{1,3}$/.test(x));
}

// The style code search 1 may send ("" = none).
export function searchableCode(styleCode: string): string {
  const code = productCode(styleCode);
  return code && !onlyShortDigitGroups(code) ? code : "";
}

// A 14-digit Inditex barcode is never searched (the style code and the brand
// route find these items); a 13-digit retail barcode is.
export function searchableBarcode(barcode: string): string {
  return barcode && barcode.length !== 14 ? barcode : "";
}

// Search 1, first rule that applies (Sharon 2026-11-30):
//   1. brand + model name printed      → `"{brand}" {model_name} {garment colour}`
//   2. brand + style code              → `{brand} {style_code}` (no quotes; 0
//                                         results → once more with the code alone)
//   3. no brand, 13-digit barcode      → `{barcode}`
//   4. style code, no brand            → `{style_code}` (or `"{style_code}" {model_name}`),
//                                         ONLY when the label also has a model name or an
//                                         RN / CA number (Sharon 2026-12-12); a bare code
//                                         alone is never searched
//   3b. no brand, 14-digit Inditex barcode (check digit OK, agrees with the
//       style code) → `"{MODEL}/{FABRIC}" OR "0{MODEL}{FABRIC}"` (open web,
//       the only search; strict model + fabric match; brand only suggested)
//   5. other barcode (not 14-digit)    → `{barcode}`
// Supplier codes (SG, RN, PO, CA, cut) and codes made only of short digit
// groups are never searched.
// A code alone is sent WITHOUT quotes: tested 2026-11-30, `"122897"` gives
// 0 results while `122897` finds aritzia.com and eBay "Style# 122897".
// null = nothing to search.
export function buildSearch1Query(label: LabelData): string | null {
  const code = searchableCode(label.style_code);
  const barcode = searchableBarcode(label.barcode);
  if (label.brand && label.model_name) {
    return [q(label.brand), clean(label.model_name), clean(label.garment_colour)].filter(Boolean).join(" ").slice(0, 200);
  }
  if (label.brand && code) return `${clean(label.brand)} ${clean(code)}`;
  if (!label.brand && barcode.length === 13) return barcode;
  // No brand, 14-digit Inditex barcode agreeing with the code: both written
  // forms of the code, open web (one search only, strict match on results).
  const inditex = inditexSearchQuery(label);
  if (inditex) return inditex;
  // No brand: the code is searched only with a narrowing field. RN / CA only
  // allow the search; they are never part of the query.
  const narrowed = !!label.model_name || (label.rn_ca ?? []).length > 0;
  if (code && narrowed) return label.model_name ? `${q(code)} ${clean(label.model_name)}` : clean(code);
  if (barcode) return barcode;
  return null;
}

// Search 1 sent as brand + code (rule 2) that found 0 results is tried once
// more with the code alone (unquoted). null = no retry for this label.
export function search1Retry(label: LabelData): string | null {
  const code = searchableCode(label.style_code);
  if (!label.brand || label.model_name || !code) return null;
  return clean(code);
}

// True when search 1 looks for the printed model name (rule 1 above).
export function search1ByModelName(label: LabelData): boolean {
  return !!(label.brand && label.model_name);
}

const clean = (s: string) => s.replace(/"/g, "").replace(/\s+/g, " ").trim();
const q = (s: string) => `"${clean(s)}"`;

// Search 2: brand + product name (from a page hit) + garment colour, else
// brand + model name, else brand + garment type + garment colour. Needs a
// brand (from the label or a matched page).
export function buildSearch2Query(
  label: LabelData,
  hint: { brand?: string; productName?: string }
): string | null {
  const brand = label.brand || hint.brand || "";
  if (!brand) return null;
  const colour = clean(label.garment_colour);
  if (hint.productName) {
    const withColour = colour && !hint.productName.toLowerCase().includes(colour.toLowerCase());
    return `${q(brand)} ${clean(hint.productName)}${withColour ? " " + colour : ""}`.slice(0, 200);
  }
  if (label.model_name) return `${q(brand)} ${clean(label.model_name)}`.slice(0, 200);
  const parts = [label.sub_category || label.category, colour].filter(Boolean);
  if (parts.length < 2) return null; // too vague to be worth 2 credits
  return `${q(brand)} ${clean(parts.join(" "))}`.slice(0, 200);
}
