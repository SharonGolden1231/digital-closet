import Anthropic from "@anthropic-ai/sdk";
import { getAdminClient, requireUser, validImage } from "./_lib/gate.js";
import {
  DEFAULT_LABEL_MODEL,
  LabelImage,
  runLabelRead,
} from "./_lib/label-prompt.js";
import { applyBarcodeChecks } from "./_lib/label-checks.js";

// Label reading v2 (batch upload): 1–3 label photos of ONE item → one result.
// No database writes to closet_items here; each call is logged to
// match_attempts with the service key.

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

const MAX_IMAGES = 3;

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const userId = await requireUser(req, res, "label-read");
    if (!userId) return;

    const images = req.body?.images;
    if (!Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ error: "Add at least one label photo." });
    }
    if (images.length > MAX_IMAGES) {
      return res.status(400).json({ error: "Up to 3 label photos per item." });
    }
    for (const img of images) {
      if (!img || !validImage(img.imageBase64, img.mediaType)) {
        return res.status(400).json({ error: "Missing or unsupported image data" });
      }
    }

    const model = process.env.LABEL_MODEL || DEFAULT_LABEL_MODEL;
    const run = await runLabelRead(
      client,
      model,
      images.map((img: any): LabelImage => ({
        imageBase64: img.imageBase64,
        mediaType: img.mediaType,
      }))
    );

    if (!run.result) {
      await logAttempt(userId, null, model, run.responseMs, run.costUsd);
      return res.status(502).json({
        status: "unreadable",
        message: "Scan failed to produce a readable result — try again.",
      });
    }

    // Server checks after the model: barcode check digit, then the
    // barcode/style-code colour cross-check (api/_lib/label-checks.ts).
    const result = applyBarcodeChecks(run.result, run.raw);

    await logAttempt(userId, result, model, run.responseMs, run.costUsd);
    return res.status(200).json(result);
  } catch (error: any) {
    console.error("Label read error:", error?.message || error);
    return res.status(500).json({
      status: "unreadable",
      message: "Scan failed — try better lighting or a closer shot.",
    });
  }
}

// Logging failures never block the user's result.
async function logAttempt(
  userId: string,
  result: any,
  model: string,
  responseMs: number,
  cost: number
) {
  const admin = getAdminClient();
  if (!admin) return;
  const { error } = await admin.from("match_attempts").insert({
    user_id: userId,
    item_id: null,
    brand: result?.brand || null,
    decoded_fields: result,
    decode_ok: result?.status === "ok" || result?.status === "partial",
    decode_method: `label_read_v2:${model}`,
    response_ms: responseMs,
    cost_usd: Number(cost.toFixed(6)),
  });
  if (error) console.error("match_attempts log failed:", error.message);
}
