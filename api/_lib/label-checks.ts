// Server-side checks on a label read, applied after the model returns
// (api/label-read.ts and the eval in scripts/label-eval/run.ts use the same
// function, so the eval scores exactly what the endpoint returns).
//
// 0. Formatting clean-up: brand and codes trimmed of spaces and trailing
//    punctuation; a leading label such as "C:" removed from the colour code.
// 1. Barcode check digit (GTIN-8/12/13/14). A barcode that fails is never
//    returned as `barcode`: the digits move to `barcode_unverified` and
//    "barcode" is added to `conflicts`. The status is then decided again, so
//    a label with no style code and no valid barcode cannot be "ok".
//    Same treatment for a valid barcode that contains the style code's
//    MODEL+FABRIC at positions 2–8 but is not 14 digits long.
// 2. Barcode / label cross-check (14-digit barcodes only). When digits 2–5
//    and 6–8 equal the MODEL and FABRIC of style_code, digits 9–11 are the
//    colour: they fill an empty color_code, and win over a different read
//    (with "color_code" added to `conflicts`). Never applied when the digits
//    do not match the style code.

import { type LabelReadResult, setStatus } from "./label-prompt.js";
import { normalizeBrand } from "../../shared/brandNormalize.js";

const GTIN_LENGTHS = [8, 12, 13, 14];

export function gtinCheckDigitValid(digits: string): boolean {
  if (!/^\d+$/.test(digits) || !GTIN_LENGTHS.includes(digits.length)) return false;
  const body = digits.slice(0, -1).split("").reverse();
  let sum = 0;
  body.forEach((d, i) => {
    sum += Number(d) * (i % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

// "4239/311" or "6280 226" → { model: "4239", fabric: "311" }; anything else → null.
function modelAndFabric(styleCode: string): { model: string; fabric: string } | null {
  const m = styleCode.trim().match(/^(\d{4})\s*[/\s]\s*(\d{3})$/);
  return m ? { model: m[1], fabric: m[2] } : null;
}

function addConflict(result: LabelReadResult, field: string) {
  if (!result.conflicts.includes(field)) result.conflicts.push(field);
}

// Returns a new result; the input is not changed. `raw` is the model's parsed
// JSON (needed to decide the status again exactly as normalizeLabelResult does).
// Trims spaces and trailing punctuation ("VINCE." → "VINCE", "6688/555," → "6688/555").
function cleanValue(v: string): string {
  return v.trim().replace(/[\s.,;:!?\-_/\\|]+$/, "").trim();
}

// Strips a leading label such as "C:" / "Col:" / "Colour:" from a colour code ("C:99" → "99").
function cleanColourCode(v: string): string {
  return cleanValue(v.trim().replace(/^[A-Za-z]{1,8}\s*:\s*/, ""));
}

export function applyBarcodeChecks(input: LabelReadResult, raw: any): LabelReadResult {
  const result: LabelReadResult = JSON.parse(JSON.stringify(input));
  if (result.status === "not_a_tag") return result;

  // 0. Normalise read values (formatting only, never content).
  result.brand = cleanValue(result.brand);
  // Company name → brand; the Inditex group name ("ITX") → no brand
  // (shared/brandNormalize.ts). The status is set again below.
  result.brand = normalizeBrand(result.brand).brand;
  result.style_code = cleanValue(result.style_code);
  result.color_code = cleanColourCode(result.color_code);
  result.model_name = cleanValue(result.model_name);

  let barcodeRejected = false;
  const reject = () => {
    result.barcode_unverified = result.barcode;
    result.barcode = "";
    addConflict(result, "barcode");
    barcodeRejected = true;
  };

  // 1. Check digit.
  if (result.barcode && !gtinCheckDigitValid(result.barcode)) reject();

  // 2. Length check: a valid barcode that carries the style code's
  //    MODEL+FABRIC at positions 2–8 is an Inditex-style 14-digit barcode;
  //    any other length means a digit was dropped or added (a dropped last
  //    digit can still pass the check digit by chance).
  if (result.barcode && result.barcode.length !== 14) {
    const mf = modelAndFabric(result.style_code);
    if (mf && result.barcode.slice(1, 8) === mf.model + mf.fabric) reject();
  }

  if (result.barcode.length === 14) {
    const mf = modelAndFabric(result.style_code);
    if (mf && result.barcode.slice(1, 5) === mf.model && result.barcode.slice(5, 8) === mf.fabric) {
      const colour = result.barcode.slice(8, 11);
      if (!result.color_code) {
        result.color_code = colour;
      } else if (result.color_code.replace(/\s/g, "") !== colour) {
        result.color_code = colour;
        addConflict(result, "color_code");
      }
    }
  }

  const p = raw && typeof raw === "object" ? raw : {};
  // A rejected barcode counts as "a code is visible but not read fully":
  // with no style code the user is asked to retake.
  setStatus(result, p.status, p.code_unreadable === true || barcodeRejected);
  return result;
}
