import Anthropic from "@anthropic-ai/sdk";
import { requireUser, validImage } from "../gate.js";
import { normalizeBrand } from "../../../shared/brandNormalize.js";
import {
  CLASSIFICATION_RULES,
  JSON_ONLY,
  SIZE_RULE,
  STATUS_MESSAGES,
  STEP0_NOT_A_TAG,
  STRUCTURE_RULES,
  parseModelJson,
  responseText,
} from "../label-prompt.js";
const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

// Brand tables, the colour table, the barcode "decoder" and the online search
// step were removed on 2026-11-30 (wrong data). The response format is
// unchanged so the current Tag Scan screen keeps working; "search" and
// "discontinued_likely" are now always empty/false.
const TAG_SCAN_SYSTEM_PROMPT = `You are the Tag Intelligence Agent for a premium Digital Closet application. You receive photos of clothing inner labels and care tags, extract all readable data exactly as printed, and return a structured item classification.

${STEP0_NOT_A_TAG}

## STEP 1 — OCR EXTRACTION
Read every piece of text visible on the tag. Extract:
- Brand name (only if printed on the tag)
- Reference/Style number (e.g. "Ref. 1234/567/800" or "Style: ABC-123")
- RN number (e.g. "RN 12345") or RUC number, exactly as printed
- CA number (Canadian dealer number, e.g. "CA 12345"), exactly as printed
- Barcode number, exactly as printed
- Country of manufacture
- Fabric composition (e.g. "100% Cotton", "80% Polyester 20% Elastane")
- Size, in whatever format and wherever it is printed (see SIZE RULE)
- Care instructions if visible

${STRUCTURE_RULES}
In this output: "reference" = the style code as defined above (e.g. "7684/359"), "decoded.color_code" = the colour code as printed (e.g. "427"). Leave "decoded.color_from_ref", "decoded.size_international" and "decoded.brand_group" empty: never decode a colour name, size or brand group from a code.

${SIZE_RULE}

${CLASSIFICATION_RULES.replace("## GARMENT CLASSIFICATION", "## STEP 2 — GARMENT CLASSIFICATION")}

## OUTPUT FORMAT
${JSON_ONLY}

Return ONLY valid JSON, no markdown:
{
  "status": "success" or "partial" or "unreadable" or "not_a_tag",
  "message": "Tag decoded. ✓" or specific issue,
  "extracted": {
    "brand": "",
    "reference": "",
    "rn_number": "",
    "ca_number": "",
    "barcode": "",
    "country": "",
    "composition": "",
    "size_raw": "",
    "size_decoded": "",
    "size_printed": "",
    "size_system": "",
    "size_equivalents": [],
    "size_evidence": "",
    "body_fit": {}
  },
  "decoded": {
    "color_from_ref": "",
    "color_code": "",
    "size_international": "",
    "brand_group": ""
  },
  "classification": {
    "name": "",
    "category": "",
    "sub_category": "",
    "sub_category_confidence": "high or low",
    "category_source": "label or guess",
    "colors": [],
    "pattern": "",
    "fit": "",
    "material": ""
  },
  "source_signals": ["tag_scan"]
}

If the image is not a clothing tag: { "status": "not_a_tag", "message": "This doesn't look like a clothing tag." }
If tag is completely unreadable: { "status": "unreadable", "message": "Can't read this tag — try better lighting or a closer shot." }
If tag is partially readable: return what you can with "status": "partial" and flag uncertain fields.`;

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
        const userId = await requireUser(req, res, "tag-scan");
    if (!userId) return;
    const { imageBase64, mediaType } = req.body;

    if (!validImage(imageBase64, mediaType)) {
      return res.status(400).json({ error: "Missing image data" });
    }

    const response = await client.messages.create({
      model: "claude-opus-4-5",
      max_tokens: 2048,
      temperature: 0,
      system: TAG_SCAN_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType,
                data: imageBase64,
              },
            },
            {
              type: "text",
              text: "Read this clothing tag completely. Extract all text exactly as printed, classify the garment, and return the full JSON payload.",
            },
          ],
        },
      ],
    });

    // Model output can include a complete, valid JSON object followed by
    // extra trailing content (or, less often, leading prose despite
    // instructions not to) — parseModelJson strips anything outside the
    // outermost braces rather than trusting the model never adds anything.
    const parsed: any = parseModelJson(responseText(response.content as any[]));
    if (!parsed) {
      return res.status(502).json({
        status: "unreadable",
        message: "Scan failed to produce a readable result — try again.",
      });
    }

    const VALID_STATUSES = ["success", "partial", "unreadable", "not_a_tag"];
    if (!VALID_STATUSES.includes(parsed.status)) {
      parsed.status = parsed.classification ? "partial" : "unreadable";
    }

    // Not a tag: return only the status and a fixed message, never a
    // classification, so the app cannot save a garment from a non-tag photo.
    if (parsed.status === "not_a_tag") {
      return res.status(200).json({
        status: "not_a_tag",
        message: "This doesn't look like a clothing tag.",
      });
    }

    // A real label with no style code, no barcode and no brand (e.g. only
    // composition, care symbols, size or country) cannot identify the item.
    // Same rule as label-read v2 (setStatus in label-prompt.ts). The status
    // becomes "care_only" with identified:false; the garment classification
    // (always a guess here) and any RN/CA number read are still returned so
    // the app can offer "Save without brand". No lookup is started.
    // Brand normalization (shared/brandNormalize.ts): a company name becomes
    // the brand ("PULL & BEAR ESPAÑA S.A." → "Pull&Bear"); the Inditex group
    // name ("ITX") is no brand. What was printed is kept in brand_as_printed.
    if (parsed.extracted && typeof parsed.extracted === "object" && typeof parsed.extracted.brand === "string") {
      const nb = normalizeBrand(parsed.extracted.brand);
      if (nb.changed) {
        parsed.extracted.brand_as_printed = parsed.extracted.brand.slice(0, 120);
        parsed.extracted.brand = nb.brand;
      }
      if (nb.inditex) parsed.extracted.brand_group_inditex = true;
    }

    if (parsed.status === "success" || parsed.status === "partial") {
      const x = parsed.extracted && typeof parsed.extracted === "object" ? parsed.extracted : {};
      const filled = (v: unknown) => {
        const s = typeof v === "string" ? v.trim().toLowerCase() : typeof v === "number" ? String(v) : "";
        return s !== "" && s !== "n/a" && s !== "unknown" && s !== "null" && s !== "none";
      };
      const barcodeDigits = typeof x.barcode === "string" || typeof x.barcode === "number"
        ? String(x.barcode).replace(/\D/g, "")
        : "";
      const hasBarcode = barcodeDigits.length >= 8 && barcodeDigits.length <= 14;
      const identified = filled(x.reference) || hasBarcode || filled(x.brand);
      parsed.identified = identified;
      if (!identified) {
        parsed.status = "care_only";
        parsed.message = STATUS_MESSAGES.care_only;
      }
    }

    // Guard against the model omitting classification on partial/success/
    // care_only status — otherwise the client silently renders "decoded" with
    // every field blank instead of anything actionable.
    if (
      (parsed.status === "success" || parsed.status === "partial" || parsed.status === "care_only") &&
      !parsed.classification
    ) {
      parsed.classification = {
        name: "",
        category: "",
        sub_category: "",
        sub_category_confidence: "low",
        category_source: "guess",
        colors: [],
        pattern: "",
        fit: "",
        material: "",
      };
      if (parsed.status !== "care_only") {
        parsed.status = "partial";
        parsed.message = "Tag partially read — please review and complete the details.";
      }
    }

    // Anything not explicitly read from the label counts as a guess, so the
    // app always lets the user confirm or change the category.
    if (parsed.classification && parsed.classification.category_source !== "label") {
      parsed.classification.category_source = "guess";
    }

    // Response format unchanged for the Tag Scan screen. The colour-name
    // decoding, search suggestion and "discontinued" flag were removed from
    // the prompt, so these are always empty here.
    if (parsed.decoded && typeof parsed.decoded === "object") {
      parsed.decoded.color_from_ref = "";
      parsed.decoded.size_international = "";
      parsed.decoded.brand_group = "";
    }
    parsed.search = { query: "", suggested_sites: [] };
    parsed.discontinued_likely = false;

    if (!parsed.message || typeof parsed.message !== "string" || !parsed.message.trim()) {
      parsed.message =
        parsed.status === "success"
          ? "Tag decoded ✓"
          : parsed.status === "partial"
          ? "Tag partially read — please review and complete the details."
          : "Couldn't read this tag clearly — try a closer, well-lit shot.";
    }

    return res.status(200).json(parsed);
  } catch (error: any) {
    console.error("Tag scan error:", error);
    return res.status(500).json({
      status: "unreadable",
      message: "Scan failed — try better lighting or a closer shot.",
      error: "Tag scan failed",

    });
  }
}
