// Shared label-reading rules for tag-scan (v1 response format) and
// label-read (v2, batch upload). Brand tables, the Inditex colour table and
// the barcode "decoder" were removed on 2026-11-30: they contained wrong data.
// Only structure rules verified in the 2026-11-29 tag test remain.

// ---------- Models and prices ----------
// Price per token in USD, checked 2026-11-30 against Anthropic's published
// prices (per million tokens: input / output).
export const MODEL_PRICES_CHECKED = "2026-11-30";
export const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-4-5": { input: 5 / 1_000_000, output: 25 / 1_000_000 },
  "claude-sonnet-5-5": { input: 2 / 1_000_000, output: 10 / 1_000_000 },
  "claude-haiku-5-5": { input: 0.1 / 1_000_000, output: 0.5 / 1_000_000 },
};

export const DEFAULT_LABEL_MODEL = "claude-opus-4-5";

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICES[model];
  if (!p) return 0;
  return inputTokens * p.input + outputTokens * p.output;
}

// claude-sonnet-5-5 and claude-haiku-5-5 reject a non-default temperature
// (HTTP 400), so temperature 0 is only sent to models that accept it.
export function acceptsTemperature(model: string): boolean {
  return model === "claude-opus-4-5";
}

// Newer models can return thinking blocks before the answer; take the text.
export function responseText(content: any[]): string {
  const block = (content || []).find((b: any) => b && b.type === "text");
  return block ? String(block.text || "") : "";
}

// Strips code fences and anything outside the outermost braces, then parses.
export function parseModelJson(text: string): any | null {
  let clean = text.replace(/```json\n?|\n?```/g, "").trim();
  const first = clean.indexOf("{");
  const last = clean.lastIndexOf("}");
  if (first !== -1 && last !== -1 && last > first) clean = clean.slice(first, last + 1);
  try {
    return JSON.parse(clean);
  } catch {
    return null;
  }
}

// ---------- Shared prompt sections ----------
export const STEP0_NOT_A_TAG = `## STEP 0 — IS THIS A CLOTHING TAG?
Before anything else, decide whether the image shows a clothing label or care tag: a sewn-in neck or side label, a care-instruction label, or a hang tag / price tag attached to a garment.
A photo of the garment itself is NOT a tag, even if it shows a printed slogan, a logo, a logo patch, an embroidered brand name, or text on the surface underneath it.
If it is not a tag, return ONLY:
{ "status": "not_a_tag", "message": "This doesn't look like a clothing tag." }
and stop. Do not classify the garment.

Never invent tag data: fill a field only from text you can actually read on the tag. If a value is not printed on the tag, leave it empty. Do not infer size, fabric, country, reference, RN or barcode from how the garment looks.`;

export const STRUCTURE_RULES = `## LABEL STRUCTURE RULES
- Copy every code exactly as printed. Never complete, correct or decode a code from memory.
- Reference with slashes, MODEL/FABRIC/COLOUR[/SIZE] (e.g. "7684/359/427/38", "4239/311/434/M"): style_code = MODEL/FABRIC ("7684/359"), color_code = COLOUR ("427"), and the last part, if it is a size, goes to the size fields, never into style_code.
- A label with separate fields "Modelo / Calidad / Color" (or Model / Quality / Colour): style_code = "Modelo/Calidad" (e.g. "6688/555"), color_code = Color ("716").
- A code printed with spaces instead of slashes, usually next to the barcode (e.g. "6280 226 200 01"), has the same meaning as MODEL/FABRIC/COLOUR/SIZE: style_code = "6280/226", color_code = "200", and the last part ("01") is a size code. Copy each part exactly as printed; do not derive anything. Put the size code in other_codes as {"label": "size code", "value": "01"}, never in style_code, and never use it as size_printed when a size is printed elsewhere on the label.
- Barcode: digits only, all digits as printed (8–14 digits), no spaces. Do not derive anything from it.
- A size printed at the end of any reference line is a size, not part of the reference.
- Brand: only if the brand name or logo is printed on this label. If not printed, leave it empty (never infer the brand from a code, an RN number or the label's layout).
- model_name: a product name printed on the label (e.g. LARA, CLYDE, PARKER), else empty.
- other_codes: every other code printed (RN, CA, PO, cut, article, season, date), each as {"label": "...", "value": "..."} exactly as printed.
- If a code is visible but too blurry or cut off to read every character, do NOT return a partial or guessed code: leave that field empty and set "code_unreadable": true.`;

export const SIZE_RULE = `SIZE RULE (applies to every brand; work out each label's structure yourself):
- Find every size printed anywhere on the label, in any format: letter sizes (XXS to XXXL), numeric sizes with or without a country (EU 38, US 6, UK 10, IT 42, FR 40, MEX 28, JP 9), waist/length (W32 L34, 32/34), children's sizes (age like 4Y, or height like 104 cm), shoe sizes, multi-country size tables, and a size printed as the last part of a reference or style line (for example "3046/352/704/S" means size S).
- size_printed: the main size exactly as printed (e.g. "S", "38", "W32 L34"). size_system: one of letter, EU, US, UK, IT, FR, MX, JP, waist_length, kids, shoe, other. size_equivalents: every other size printed on the label, as {"system": "", "value": ""}. size_evidence: the exact label text you took size_printed from.
- Body codes such as Chinese "165/84A" (height/chest or bust) or "165/66A" (height/waist): put the code in size_raw and the numbers in body_fit as {"height_cm": 165, "chest_cm": 84} or {"height_cm": 165, "waist_cm": 66}. Never convert a body code into a letter size.
- A printed size always wins over any size suggested by a barcode or code. Set size_decoded to size_printed. If no size is printed anywhere, leave size_printed and size_decoded empty and do not guess.`;

export const CLASSIFICATION_RULES = `## GARMENT CLASSIFICATION
Category: Top | Bottom | Outerwear | Dress | Jumpsuit | Footwear | Accessory | Activewear | Swimwear | Sleepwear

Sub-Category:
- Top → T-Shirt, Tank Top, Button-Down, Blouse, Polo, Hoodie, Sweatshirt, Sweater, Cardigan, Knit Vest, Crop Top
- Bottom → Jeans, Chinos, Tailored Trousers, Shorts, Skirt, Leggings, Joggers
- Outerwear → Bomber, Trench Coat, Puffer, Blazer, Denim Jacket, Leather Jacket
- Dress → Mini Dress, Midi Dress, Maxi Dress, Wrap Dress, Slip Dress
- Footwear → Sneakers, Boots, Loafers, Heels, Sandals, Slides
- Accessory → Belt, Bag, Hat, Scarf, Sunglasses, Watch, Jewelry

Classification rules:
- Sweaters, cardigans and knit vests are Category Top (sub-category Sweater, Cardigan or Knit Vest), never Outerwear
- Joggers and sweatpants are Category Bottom, sub-category Joggers

Colors (max 2; only a colour name printed on the label or fabric visible in the photo, never decoded from a colour code): Black, White, Navy, Grey, Beige, Brown, Red, Pink, Orange, Yellow, Green, Blue, Purple, Cream, Olive, Burgundy, Camel, Tan

Pattern: Solid | Striped | Plaid | Check | Floral | Graphic | Abstract | Animal Print | Camo | Tie-Dye | Houndstooth | Polka Dot | Color Block

Fit: Slim | Regular | Relaxed | Oversized | Cropped | Tailored | null

Category source (required): set "category_source" to "label" ONLY if text printed on the tag names the garment type (for example a hang tag that says "TRENCH COAT" or "JEANS"). In every other case set it to "guess". Never present a guess as decoded.`;

export const JSON_ONLY = `Your entire response must be ONLY the JSON object — nothing before it, nothing after it. The first character of your response must be "{" and the last character must be "}". Do not repeat the object, do not add a second copy, do not add any closing remarks after it.`;

// ---------- v2 prompt (label-read) ----------
export const LABEL_READ_SYSTEM_PROMPT = `You read photos of clothing labels for a Digital Closet app. You receive 1 to 3 photos of labels from ONE garment (for example the brand label and the care/code label). Combine them into one result.

${STEP0_NOT_A_TAG}
If at least one photo is a tag, ignore any photo that is not a tag and read the others.

${STRUCTURE_RULES}
- Several photos of the same item: combine them into one result; if two photos disagree on a field, keep the clearer one and add the field name to "conflicts".

${SIZE_RULE}

${CLASSIFICATION_RULES}

## OUTPUT FORMAT
${JSON_ONLY}
{
  "status": "ok" | "partial" | "care_only" | "brand_only" | "unreadable" | "not_a_tag",
  "brand": "",
  "style_code": "",
  "color_code": "",
  "barcode": "",
  "model_name": "",
  "garment_colour": "",
  "size_printed": "",
  "size_system": "",
  "size_equivalents": [],
  "size_evidence": "",
  "size_raw": "",
  "body_fit": {},
  "composition": "",
  "country": "",
  "other_codes": [],
  "code_unreadable": false,
  "classification": {
    "category": "",
    "sub_category": "",
    "sub_category_confidence": "high or low",
    "category_source": "label or guess",
    "colors": [],
    "pattern": "",
    "fit": ""
  },
  "conflicts": []
}
garment_colour: the colour of the garment's own fabric visible around the label in the photo (a plain colour word, e.g. "Beige", "Navy"), never the colour of the label itself; empty if no garment fabric is visible.
Status guide (the server makes the final decision from the fields): "ok" = a style code or barcode was read; "care_only" = only care symbols, composition or country, no code and no brand; "brand_only" = brand but no code; "unreadable" = a code is visible but cannot be read fully.`;

export const LABEL_READ_USER_TEXT =
  "These photos are labels from one garment. Read every label exactly as printed and return the JSON.";

// ---------- v2 output type and server-side status ----------
export type LabelStatus =
  | "ok"
  | "partial"
  | "care_only"
  | "brand_only"
  | "unreadable"
  | "not_a_tag";

export interface LabelReadResult {
  status: LabelStatus;
  message: string;
  brand: string;
  style_code: string;
  color_code: string;
  barcode: string;
  // Digits read from a barcode that failed the check digit (set by
  // applyBarcodeChecks in label-checks.ts); never used as a barcode.
  barcode_unverified: string;
  model_name: string;
  // Colour of the garment fabric visible around the label ("" if none).
  garment_colour: string;
  size_printed: string;
  size_system: string;
  size_equivalents: { system: string; value: string }[];
  size_evidence: string;
  size_raw: string;
  body_fit: Record<string, number>;
  composition: string;
  country: string;
  other_codes: { label: string; value: string }[];
  classification: {
    category: string;
    sub_category: string;
    sub_category_confidence: string;
    category_source: "label" | "guess";
    colors: string[];
    pattern: string;
    fit: string;
  };
  conflicts: string[];
}

export const STATUS_MESSAGES: Record<LabelStatus, string> = {
  ok: "",
  partial: "",
  care_only:
    "This side has no product code. Photograph the other side, the paper price tag, or the small label with the barcode.",
  brand_only: "Found the brand. Is there another label inside with a code?",
  unreadable: "Part of the code is unreadable. Retake closer, with more light.",
  not_a_tag: "This doesn't look like a clothing tag.",
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

function list<T>(v: unknown, map: (x: any) => T | null): T[] {
  if (!Array.isArray(v)) return [];
  return v.map(map).filter((x): x is T => x !== null);
}

// Final status from the fields, not from the model: no style code and no
// barcode can never be "ok" or "partial". Also sets the matching message.
export function setStatus(
  result: LabelReadResult,
  modelStatus: unknown,
  codeUnreadable: boolean
): void {
  const hasCode = !!(result.style_code || result.barcode);
  let status: LabelStatus;
  if (modelStatus === "not_a_tag" && !hasCode && !result.brand) {
    status = "not_a_tag";
  } else if (hasCode) {
    status = result.brand && result.size_printed ? "ok" : "partial";
  } else if (codeUnreadable || modelStatus === "unreadable") {
    status = "unreadable";
  } else if (result.brand) {
    status = "brand_only";
  } else {
    status = "care_only";
  }
  result.status = status;
  result.message = STATUS_MESSAGES[status];
}

// Turns the model's JSON into the fixed response shape and decides the status
// from the fields, so a model mistake cannot claim "ok" without a code.
export function normalizeLabelResult(parsed: any): LabelReadResult {
  const p = parsed && typeof parsed === "object" ? parsed : {};
  const c = p.classification && typeof p.classification === "object" ? p.classification : {};

  // Barcode: digits only; anything outside 8–14 digits is not a barcode.
  let barcode = str(p.barcode).replace(/\D/g, "");
  if (barcode.length < 8 || barcode.length > 14) barcode = "";

  const bodyFit: Record<string, number> = {};
  if (p.body_fit && typeof p.body_fit === "object" && !Array.isArray(p.body_fit)) {
    for (const [k, v] of Object.entries(p.body_fit)) {
      if (typeof v === "number" && Number.isFinite(v)) bodyFit[k] = v;
    }
  }

  const result: LabelReadResult = {
    status: "partial",
    message: "",
    brand: str(p.brand),
    style_code: str(p.style_code),
    color_code: str(p.color_code),
    barcode,
    barcode_unverified: "",
    model_name: str(p.model_name),
    garment_colour: str(p.garment_colour).slice(0, 40),
    size_printed: str(p.size_printed),
    size_system: str(p.size_system),
    size_equivalents: list(p.size_equivalents, (x) =>
      x && typeof x === "object" ? { system: str(x.system), value: str(x.value) } : null
    ),
    size_evidence: str(p.size_evidence),
    size_raw: str(p.size_raw),
    body_fit: bodyFit,
    composition: str(p.composition),
    country: str(p.country),
    other_codes: list(p.other_codes, (x) =>
      x && typeof x === "object" ? { label: str(x.label), value: str(x.value) } : null
    ),
    classification: {
      category: str(c.category),
      sub_category: str(c.sub_category),
      sub_category_confidence: c.sub_category_confidence === "high" ? "high" : "low",
      category_source: c.category_source === "label" ? "label" : "guess",
      colors: list(c.colors, (x) => (typeof x === "string" && x.trim() ? x.trim() : null)).slice(0, 2),
      pattern: str(c.pattern),
      fit: str(c.fit),
    },
    conflicts: list(p.conflicts, (x) => (typeof x === "string" && x.trim() ? x.trim() : null)),
  };

  setStatus(result, p.status, p.code_unreadable === true);

  // Not a tag: return nothing that could be saved as a garment.
  if (result.status === "not_a_tag") {
    result.garment_colour = "";
    result.classification = {
      category: "", sub_category: "", sub_category_confidence: "low",
      category_source: "guess", colors: [], pattern: "", fit: "",
    };
  }
  return result;
}

// ---------- One label read (shared by the endpoint and the eval script) ----------
export interface LabelImage {
  imageBase64: string;
  mediaType: string;
}

export interface LabelReadRun {
  result: LabelReadResult | null; // null = model reply could not be parsed
  raw: any | null; // the model's parsed JSON, before any server rule
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  responseMs: number;
}

export async function runLabelRead(
  client: any,
  model: string,
  images: LabelImage[]
): Promise<LabelReadRun> {
  const started = Date.now();
  const content: any[] = images.map((img) => ({
    type: "image",
    source: { type: "base64", media_type: img.mediaType, data: img.imageBase64 },
  }));
  content.push({ type: "text", text: LABEL_READ_USER_TEXT });

  const params: any = {
    model,
    max_tokens: 4096,
    system: LABEL_READ_SYSTEM_PROMPT,
    messages: [{ role: "user", content }],
  };
  if (acceptsTemperature(model)) params.temperature = 0;

  const response = await client.messages.create(params);
  const inputTokens = Number(response?.usage?.input_tokens) || 0;
  const outputTokens = Number(response?.usage?.output_tokens) || 0;
  const parsed = parseModelJson(responseText(response?.content));
  return {
    result: parsed ? normalizeLabelResult(parsed) : null,
    raw: parsed,
    model,
    inputTokens,
    outputTokens,
    costUsd: costUsd(model, inputTokens, outputTokens),
    responseMs: Date.now() - started,
  };
}
