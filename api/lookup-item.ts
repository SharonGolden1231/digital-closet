import Anthropic from "@anthropic-ai/sdk";
import { waitUntil } from "@vercel/functions";
import { userClient } from "./_lib/closet.js";
import { getAdminClient, getBearerToken, requireUser } from "./_lib/gate.js";
import { cronAuthorized, cronSecret } from "./_lib/secrets.js";
import { ITEM_COLUMNS, runLookup, type ItemRow } from "./_lib/lookup/pipeline.js";
import {
  loadSettings,
  markDeferred,
  nextDeferred,
  nextWaveRequest,
  picturesOnForUser,
  runAutoLookup,
  userLookupsToday,
  warnIfGlobalLevelReached,
} from "./_lib/lookup/auto.js";

// Reference lookup + duplicate check for ONE closet item (Brief B).
// POST { item_id }: "Find this item". The item is read with the caller's own
// token, so RLS refuses other users' items (404). Results are written with
// the service key. 200 = finished (also when the time budget ran out after a
// candidate passed the rules: lookup.cap_hit "time"), 202 = time budget used
// up with no candidate yet (item stays 'searching'; retry), 429 + deferred =
// today's lookup limit reached (the item is looked up automatically tomorrow).
//
// GET /api/lookup-deferred (rewrite to ?op=deferred), daily cron with
// CRON_SECRET: runs the lookups that were deferred before today, a few at a
// time; each invocation answers at once, works in waitUntil and starts the
// next one while deferred items remain.

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const RATE_LIMIT = 40; // lookups per user per 10 minutes (a batch is ≤ 30)
const RATE_WINDOW_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHAIN = 40; // invocations per cron run (40 × 4 = 160 items a day)

export default async function handler(req: any, res: any) {
  if (req.method === "GET" && req.query?.op === "deferred") {
    return deferredRun(req, res);
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const userId = await requireUser(req, res, "lookup-item");
    if (!userId) return;

    const itemId = req.body?.item_id;
    if (typeof itemId !== "string" || !UUID.test(itemId)) {
      return res.status(400).json({ error: "Missing or invalid item_id." });
    }

    const admin = getAdminClient();
    const db = userClient(getBearerToken(req));
    if (!admin || !db) {
      console.error("Lookup misconfigured: Supabase server settings are missing");
      return res.status(500).json({ error: "Service unavailable" });
    }

    // Rate limit: requireUser has just recorded this call, so it is counted.
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
    const { count, error: countError } = await admin
      .from("events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("event_type", "ai_call")
      .eq("payload->>endpoint", "lookup-item")
      .gte("created_at", since);
    if (countError) {
      console.error("Lookup rate check failed:", countError.message);
      return res.status(500).json({ error: "Service unavailable" });
    }
    if ((count ?? 0) > RATE_LIMIT) {
      return res.status(429).json({ error: "Too many lookups — trying again shortly.", retry: true });
    }

    // Ownership: read with the user's token (RLS). Another user's item, a
    // deleted item or a wrong id all answer 404.
    const { data: item, error: itemError } = await db
      .from("closet_items")
      .select(ITEM_COLUMNS)
      .eq("id", itemId)
      .is("deleted_at", null)
      .maybeSingle();
    if (itemError) {
      console.error("Lookup item read failed:", itemError.message);
      return res.status(500).json({ error: "Service unavailable" });
    }
    if (!item || (item as any).user_id !== userId) {
      return res.status(404).json({ error: "Item not found." });
    }

    // Daily lookup cap per user (this call is already counted): over it, the
    // item is deferred and looked up automatically tomorrow.
    const settings = await loadSettings(admin);
    if ((await userLookupsToday(admin, userId)) > settings.userDaily) {
      await markDeferred(admin, userId, itemId);
      return res.status(429).json({
        error: "Today's lookup limit is reached. This item will be looked up automatically tomorrow.",
        deferred: true,
      });
    }
    await warnIfGlobalLevelReached(admin, settings);

    const outcome = await runLookup({
      admin,
      userDb: db,
      client,
      userId,
      item: item as ItemRow,
      pilot: await picturesOnForUser(admin, settings, userId),
    });
    return res.status(outcome.httpStatus).json(outcome.body);
  } catch (error: any) {
    console.error("Lookup error:", error?.message || error);
    return res.status(500).json({ error: "Lookup failed — try again." });
  }
}

async function deferredRun(req: any, res: any) {
  const secret = cronSecret();
  if (!secret) {
    console.error("lookup-deferred: CRON_SECRET is missing or too short");
    return res.status(500).json({ error: "Not configured" });
  }
  if (!cronAuthorized(req.headers?.authorization, secret)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const admin = getAdminClient();
  if (!admin) return res.status(500).json({ error: "Not configured" });

  const depth = Math.max(0, Math.min(MAX_CHAIN, Number(req.query?.depth) || 0));
  const host = String(req.headers?.["x-forwarded-host"] || req.headers?.host || "");

  // Answer at once; the wave runs in waitUntil (function limit 30 s).
  waitUntil(
    (async () => {
      try {
        const wave = await nextDeferred(admin);
        const results = await Promise.all(wave.map((r) => runAutoLookup(admin, r.user_id, r.id, "deferred")));
        // A lookup that failed before it started stays deferred until tomorrow.
        for (let i = 0; i < wave.length; i++) {
          if (results[i] === "failed") await markDeferred(admin, wave[i].user_id, wave[i].id);
        }
        console.log(`lookup-deferred wave ${depth}: ${wave.length} items: ${results.join(", ") || "none"}`);
        if (wave.length && depth + 1 < MAX_CHAIN) {
          const more = await nextDeferred(admin);
          const call = more.length ? nextWaveRequest(depth + 1, host, secret) : null;
          if (more.length && !call) console.error("lookup-deferred: no own address to start the next wave");
          if (call) {
            const next = await fetch(call.url, { headers: call.headers });
            if (next.status !== 202) console.error("lookup-deferred: next wave refused, status", next.status);
          }
        }
      } catch (e: any) {
        console.error("lookup-deferred failed:", e?.message || e);
      }
    })()
  );
  return res.status(202).json({ started: true, depth });
}
