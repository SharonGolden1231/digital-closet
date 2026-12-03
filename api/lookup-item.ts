import Anthropic from "@anthropic-ai/sdk";
import { userClient } from "./_lib/closet.js";
import { getAdminClient, getBearerToken, requireUser } from "./_lib/gate.js";
import { ITEM_COLUMNS, runLookup, type ItemRow } from "./_lib/lookup/pipeline.js";

// Reference lookup + duplicate check for ONE closet item (Brief B).
// POST { item_id }. The item is read with the caller's own token, so RLS
// refuses other users' items (404). Results are written with the service key.
// 200 = finished (also when the time budget ran out after a candidate passed
// the rules: lookup.cap_hit "time"), 202 = time budget used up with no
// candidate yet (item stays 'searching'; retry).

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const RATE_LIMIT = 40; // lookups per user per 10 minutes (a batch is ≤ 30)
const RATE_WINDOW_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: any, res: any) {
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

    const { data: profile } = await admin
      .from("profiles")
      .select("web_image_pilot")
      .eq("id", userId)
      .maybeSingle();

    const outcome = await runLookup({
      admin,
      userDb: db,
      client,
      userId,
      item: item as ItemRow,
      pilot: (profile as any)?.web_image_pilot === true,
    });
    return res.status(outcome.httpStatus).json(outcome.body);
  } catch (error: any) {
    console.error("Lookup error:", error?.message || error);
    return res.status(500).json({ error: "Lookup failed — try again." });
  }
}
