// Automatic lookup after a save (Sharon 2026-12-15, feat/photo-link).
//
//   * Runs on the server after /api/items answers (waitUntil), for an item
//     with a style code or barcode. Pictures on for the user: every such item.
//     Pictures off: only when the brand is missing ("Unknown", "ITX") or the
//     category is a guess.
//   * Per-user cap (app_settings.lookup_user_daily, 30): over it the item is
//     marked 'deferred' and the daily cron retries it the next day.
//   * Global level (app_settings.lookup_global_daily_credits, 1,000 credits
//     per UTC day): a warning is logged when reached; lookups still run.
//   * Safety net: opening the closet re-starts lookups that never ran or got
//     stuck (pickRetries).

import Anthropic from "@anthropic-ai/sdk";
import { realBrand } from "../closet.js";
import { normalizeBrand } from "../../../shared/brandNormalize.js";
import { validBarcode } from "./duplicates.js";
import { ITEM_COLUMNS, runLookup, type ItemRow, type LookupOutcome } from "./pipeline.js";

export type WebImagesMode = "off" | "pilot" | "all";

export interface LookupSettings {
  webImages: WebImagesMode;
  userDaily: number;
  globalDailyCredits: number;
}

// Used when app_settings cannot be read: pictures off, the approved caps.
export const DEFAULT_SETTINGS: LookupSettings = { webImages: "off", userDaily: 30, globalDailyCredits: 1000 };

// Events of the automatic lookup. Not "ai_call", so they do not use up the
// person's general AI allowance (gate.ts); they do count for the lookup cap.
export const AUTO_EVENT = "lookup_auto";
export const MANUAL_ENDPOINT = "lookup-item";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

let anthropic: Anthropic | null = null;
function modelClient(): Anthropic {
  if (!anthropic) anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropic;
}

// app_settings.value is jsonb: "off" / 30 (a JSON string or number).
export function parseSettings(rows: { key: string; value: unknown }[]): LookupSettings {
  const out: LookupSettings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    const v = r.value;
    if (r.key === "web_images" && (v === "off" || v === "pilot" || v === "all")) out.webImages = v;
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (r.key === "lookup_user_daily" && Number.isInteger(n) && n >= 0) out.userDaily = n;
    if (r.key === "lookup_global_daily_credits" && Number.isInteger(n) && n >= 0) out.globalDailyCredits = n;
  }
  return out;
}

export async function loadSettings(admin: any): Promise<LookupSettings> {
  const { data, error } = await admin
    .from("app_settings")
    .select("key, value")
    .in("key", ["web_images", "lookup_user_daily", "lookup_global_daily_credits"]);
  if (error) {
    console.error("app_settings read failed (defaults used):", error.message);
    return { ...DEFAULT_SETTINGS };
  }
  return parseSettings((data ?? []) as { key: string; value: unknown }[]);
}

// Web pictures shown to this user: "all", or "pilot" and the user's pilot flag.
export function picturesOn(mode: WebImagesMode, pilotFlag: boolean): boolean {
  return mode === "all" || (mode === "pilot" && pilotFlag);
}

export async function picturesOnForUser(admin: any, settings: LookupSettings, userId: string): Promise<boolean> {
  if (settings.webImages === "off") return false;
  if (settings.webImages === "all") return true;
  const { data } = await admin.from("profiles").select("web_image_pilot").eq("id", userId).maybeSingle();
  return picturesOn(settings.webImages, (data as any)?.web_image_pilot === true);
}

export interface AutoItem {
  style_code?: string | null;
  barcode?: string | null;
  brand?: string | null;
  category_source?: string | null;
}

export function hasCode(item: AutoItem): boolean {
  return !!(str(item.style_code) || validBarcode(item.barcode ?? null));
}

// Should this saved item get an automatic lookup?
export function autoLookupWanted(item: AutoItem, pictures: boolean): boolean {
  if (!hasCode(item)) return false;
  if (pictures) return true;
  const noBrand = !normalizeBrand(realBrand(item.brand)).brand;
  return noBrand || item.category_source === "guess";
}

// Start of the current UTC day (the caps are per UTC day).
export function utcDayStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

// Lookups this user started today: "Find this item" taps + automatic ones.
export async function userLookupsToday(admin: any, userId: string): Promise<number> {
  const since = utcDayStart();
  const [manual, auto] = await Promise.all([
    admin
      .from("events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("event_type", "ai_call")
      .eq("payload->>endpoint", MANUAL_ENDPOINT)
      .gte("created_at", since),
    admin
      .from("events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("event_type", AUTO_EVENT)
      .gte("created_at", since),
  ]);
  if (manual.error || auto.error) {
    throw new Error("lookup count failed: " + (manual.error?.message || auto.error?.message));
  }
  return (manual.count ?? 0) + (auto.count ?? 0);
}

// Logs a warning once the day's credits reach the global level. Never blocks.
export async function warnIfGlobalLevelReached(admin: any, settings: LookupSettings): Promise<void> {
  const { data, error } = await admin.rpc("lookup_credits_today");
  if (error) {
    console.error("lookup_credits_today failed:", error.message);
    return;
  }
  const used = Number(data ?? 0);
  if (used >= settings.globalDailyCredits) {
    console.warn(
      `LOOKUP GLOBAL DAILY CREDITS REACHED: ${used} credits used today (UTC), level ${settings.globalDailyCredits}. Lookups continue.`
    );
  }
}

export async function markDeferred(admin: any, userId: string, itemId: string): Promise<void> {
  const { error } = await admin
    .from("closet_items")
    .update({ review_status: "deferred" })
    .eq("id", itemId)
    .eq("user_id", userId);
  if (error) console.error("could not mark item deferred:", error.message);
}

export type AutoResult = "skipped" | "deferred" | "done" | "searching" | "failed";

// One automatic lookup. Never throws: the save has already answered.
export async function runAutoLookup(
  admin: any,
  userId: string,
  itemId: string,
  trigger: "save" | "load" | "deferred"
): Promise<AutoResult> {
  try {
    const settings = await loadSettings(admin);
    const { data: item, error } = await admin
      .from("closet_items")
      .select(ITEM_COLUMNS)
      .eq("id", itemId)
      .eq("user_id", userId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) throw new Error("item read failed: " + error.message);
    if (!item) return "skipped";

    const pictures = await picturesOnForUser(admin, settings, userId);
    if (!autoLookupWanted(item as AutoItem, pictures)) {
      // A deferred item that no longer qualifies (brand set meanwhile) is done.
      if (trigger === "deferred") {
        await admin.from("closet_items").update({ review_status: null }).eq("id", itemId).eq("user_id", userId);
      }
      return "skipped";
    }

    if ((await userLookupsToday(admin, userId)) >= settings.userDaily) {
      await markDeferred(admin, userId, itemId);
      return "deferred";
    }
    await warnIfGlobalLevelReached(admin, settings);

    const { error: evErr } = await admin
      .from("events")
      .insert({ user_id: userId, event_type: AUTO_EVENT, item_id: itemId, payload: { trigger } });
    if (evErr) throw new Error("lookup event insert failed: " + evErr.message);

    const outcome: LookupOutcome = await runLookup({
      admin,
      // Service client: runLookup pins every item query to userId.
      userDb: admin,
      client: modelClient(),
      userId,
      item: item as ItemRow,
      pilot: pictures,
    });
    return outcome.httpStatus === 202 ? "searching" : "done";
  } catch (e: any) {
    console.error(`automatic lookup failed (${trigger}):`, e?.message || e);
    return "failed";
  }
}

// ---------- safety net on closet load ----------

export interface RetryRow {
  id: string;
  style_code?: string | null;
  barcode?: string | null;
  review_status?: string | null;
  created_at: string;
  updated_at: string;
}

export const STUCK_MS = 2 * 60 * 1000; // 'searching' longer than this = stuck
export const NEVER_RAN_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_RETRIES_PER_LOAD = 3;

// Items whose automatic lookup should be started again: stuck in
// 'searching', never looked up (saved in the last 24 h, older than 2 min),
// or deferred before today (UTC). At most MAX_RETRIES_PER_LOAD.
export function pickRetries(rows: RetryRow[], now: number = Date.now()): string[] {
  const dayStart = Date.parse(utcDayStart(new Date(now)));
  const out: string[] = [];
  for (const r of rows) {
    if (!hasCode(r)) continue;
    const created = Date.parse(r.created_at);
    const updated = Date.parse(r.updated_at);
    const stuck = r.review_status === "searching" && now - updated > STUCK_MS;
    const neverRan = !r.review_status && now - created > STUCK_MS && now - created < NEVER_RAN_WINDOW_MS;
    const deferredOld = r.review_status === "deferred" && updated < dayStart;
    if (stuck || neverRan || deferredOld) out.push(r.id);
    if (out.length >= MAX_RETRIES_PER_LOAD) break;
  }
  return out;
}

// ---------- daily cron: deferred items ----------

export const DEFERRED_WAVE = 4; // lookups run side by side in one invocation

// The request that starts the next wave. The CRON_SECRET only ever goes to
// this deployment's own addresses (Vercel's VERCEL_* variables): a host
// header that names anything else is ignored. When Deployment Protection is
// on (preview URLs), VERCEL_AUTOMATION_BYPASS_SECRET lets the call through.
// null = nowhere safe to send it.
export function nextWaveRequest(
  depth: number,
  requestHost: string,
  secret: string,
  env: Record<string, string | undefined> = process.env
): { url: string; headers: Record<string, string> } | null {
  const clean = (h: string | undefined) =>
    String(h ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const own = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]
    .map(clean)
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
  if (!own.length) return null;
  const asked = clean(requestHost);
  const host = own.includes(asked) ? asked : own[0];
  const headers: Record<string, string> = { authorization: `Bearer ${secret}` };
  const bypass = String(env.VERCEL_AUTOMATION_BYPASS_SECRET ?? "").trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  return { url: `https://${host}/api/lookup-deferred?depth=${depth}`, headers };
}

// Up to DEFERRED_WAVE deferred items from before today (UTC), oldest first.
export async function nextDeferred(admin: any): Promise<{ id: string; user_id: string }[]> {
  const { data, error } = await admin
    .from("closet_items")
    .select("id, user_id")
    .eq("review_status", "deferred")
    .is("deleted_at", null)
    .lt("updated_at", utcDayStart())
    .order("updated_at", { ascending: true })
    .limit(DEFERRED_WAVE);
  if (error) throw new Error("deferred read failed: " + error.message);
  return (data ?? []) as { id: string; user_id: string }[];
}
