// Label read v2: model comparison on the 19-item answer key.
// Run from the repo root:
//   npx tsx scripts/label-eval/run.ts --models claude-haiku-5-5 --repeats 3 --budget 2
//   npx tsx scripts/label-eval/run.ts --rescore        no calls: re-score saved outputs
//     --models a,b   which models to call (default: all three)
//     --repeats N    full runs per model (default 1)
//     --budget X     stop when THIS invocation's cost passes $X (default $5)
//
// Reads the photos from the local 'tests tags/' folder. Each photo is shrunk in
// memory the same way the app does before upload (longest side 2000 px, JPEG
// 85%) and is never written anywhere else. Needs ANTHROPIC_API_KEY in
// .env.local for new calls; key values are never printed.
//
// Every model reply is saved to scripts/label-eval/raw-outputs.json (label
// text only, no photos), tagged with a fingerprint of the prompt. Only runs
// made with the current prompt are scored. Scoring uses exactly what
// api/label-read.ts returns: normalizeLabelResult + applyBarcodeChecks.
// The "escalation" row is computed from saved runs (no extra calls): Haiku
// first, Opus's result for items where Haiku saw codes but kept none.
// Writes docs/claude-code-trial/label-eval-results.md.

import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  LABEL_READ_SYSTEM_PROMPT,
  LABEL_READ_USER_TEXT,
  MODEL_PRICES,
  MODEL_PRICES_CHECKED,
  normalizeLabelResult,
  runLabelRead,
  type LabelReadResult,
} from "../../api/_lib/label-prompt.ts";
import { applyBarcodeChecks, gtinCheckDigitValid } from "../../api/_lib/label-checks.ts";

const PHOTO_DIR = "tests tags";
const KEY_FILE = "scripts/label-eval/expected.json";
const RAW_FILE = "scripts/label-eval/raw-outputs.json";
const OUT_FILE = "docs/claude-code-trial/label-eval-results.md";
const ALL_MODELS = ["claude-opus-4-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
const BASELINE = "claude-opus-4-5";
const ESC_FIRST = "claude-haiku-5-5";
const ESC_SECOND = "claude-opus-4-5";
const ESC_NAME = "escalation (haiku → opus)";
const FIELDS = ["brand", "style_code", "color_code", "barcode", "size_printed", "status"] as const;
const KEY_FIELDS = ["style_code", "color_code", "barcode", "size_printed"] as const;
type Field = (typeof FIELDS)[number];

const PROMPT_ID = createHash("sha256")
  .update(LABEL_READ_SYSTEM_PROMPT + "\n" + LABEL_READ_USER_TEXT)
  .digest("hex")
  .slice(0, 10);

function die(msg: string): never {
  console.error("\nSTOPPED: " + msg + "\n");
  process.exit(2);
}
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const RESCORE = process.argv.includes("--rescore");
const BUDGET_USD = Number(arg("--budget") ?? 5);
const REPEATS = Number(arg("--repeats") ?? 1);
if (!(BUDGET_USD > 0)) die("--budget must be a positive number.");
if (!(REPEATS >= 1 && Number.isInteger(REPEATS))) die("--repeats must be a whole number, 1 or more.");
const MODELS = (arg("--models") ?? ALL_MODELS.join(",")).split(",").filter(Boolean);
for (const m of MODELS) if (!MODEL_PRICES[m]) die(`No price set for model ${m}.`);

// ---------- saved model outputs ----------
interface SavedItem {
  raw: any | null;
  error?: string;
  inTok: number;
  outTok: number;
  ms: number;
  cost: number;
}
interface SavedRun {
  model: string;
  prompt: string; // PROMPT_ID at the time of the run
  started: string;
  items: Record<string, SavedItem>;
}
const store: { runs: SavedRun[] } = existsSync(RAW_FILE)
  ? JSON.parse(readFileSync(RAW_FILE, "utf8"))
  : { runs: [] };
const saveStore = () => writeFileSync(RAW_FILE, JSON.stringify(store, null, 1));

// ---------- answer key ----------
type Expected = string[] | string | null; // array = acceptable values, null = must be empty, "skip"
interface Item {
  id: string;
  photos: string[];
  note: string;
  brand: Expected;
  style_code: Expected;
  color_code: Expected;
  barcode: Expected;
  size_printed: Expected;
  status: string;
}
const items: Item[] = JSON.parse(readFileSync(KEY_FILE, "utf8")).items;

// ---------- new calls ----------
let thisCost = 0;
let stoppedForBudget = false;

if (!RESCORE) {
  for (const it of items) {
    for (const p of it.photos) {
      if (!existsSync(`${PHOTO_DIR}/${p}`)) die(`Photo missing: ${PHOTO_DIR}/${p}`);
    }
  }
  if (!existsSync(".env.local")) die(".env.local not found. Run this from the repo root.");
  const env: Record<string, string> = {};
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    env[m[1]] = v;
  }
  const apiKey = process.env.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY;
  if (!apiKey) die("ANTHROPIC_API_KEY not found in .env.local.");
  const client = new Anthropic({ apiKey });

  // Photo shrink, in memory (Windows PowerShell + System.Drawing). Same as the
  // app: EXIF rotation applied, longest side 2000 px, JPEG quality 85. The path
  // is passed through an environment variable; output is base64 on stdout.
  const SHRINK_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($env:LABEL_EVAL_PHOTO)
try {
  if ($img.PropertyIdList -contains 0x0112) {
    $o = $img.GetPropertyItem(0x0112).Value[0]
    switch ($o) {
      3 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
      6 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }
      8 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }
    }
  }
  $w = $img.Width; $h = $img.Height
  $max = [Math]::Max($w, $h)
  if ($max -gt 2000) { $s = 2000 / $max; $w = [int][Math]::Round($w * $s); $h = [int][Math]::Round($h * $s) }
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $w, $h)
  $g.Dispose()
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]85)
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, $codec, $ep)
  $bmp.Dispose()
  [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
} finally { $img.Dispose() }
`;
  const photoCache = new Map<string, string>();
  const shrinkPhoto = (file: string): string => {
    const cached = photoCache.get(file);
    if (cached) return cached;
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SHRINK_PS], {
      env: { ...process.env, LABEL_EVAL_PHOTO: `${process.cwd()}/${PHOTO_DIR}/${file}`.replace(/\//g, "\\") },
      maxBuffer: 64 * 1024 * 1024,
      encoding: "utf8",
    }).trim();
    if (!out) die(`Could not shrink ${file}.`);
    photoCache.set(file, out);
    return out;
  };

  outer: for (const model of MODELS) {
    for (let rep = 1; rep <= REPEATS; rep++) {
      console.log(`\n=== ${model} run ${rep}/${REPEATS} (prompt ${PROMPT_ID}) ===`);
      const run: SavedRun = { model, prompt: PROMPT_ID, started: new Date().toISOString(), items: {} };
      store.runs.push(run);
      for (const item of items) {
        if (thisCost > BUDGET_USD) {
          stoppedForBudget = true;
          console.log(`Budget of $${BUDGET_USD} passed — stopping.`);
          saveStore();
          break outer;
        }
        const images = item.photos.map((p) => ({ imageBase64: shrinkPhoto(p), mediaType: "image/jpeg" }));
        const saved: SavedItem = { raw: null, inTok: 0, outTok: 0, ms: 0, cost: 0 };
        try {
          const r = await runLabelRead(client, model, images);
          Object.assign(saved, { raw: r.raw, inTok: r.inputTokens, outTok: r.outputTokens, ms: r.responseMs, cost: r.costUsd });
          if (!r.raw) saved.error = "reply was not valid JSON";
        } catch (e: any) {
          saved.error = `${e?.status ?? ""} ${e?.message ?? e}`.trim();
        }
        thisCost += saved.cost;
        run.items[item.id] = saved;
        saveStore(); // save as we go
        const res = saved.raw ? applyBarcodeChecks(normalizeLabelResult(saved.raw), saved.raw) : null;
        console.log(
          `${item.id.padEnd(10)} ${String(res?.status ?? "ERROR").padEnd(11)} ${(saved.ms / 1000).toFixed(1)}s $${saved.cost.toFixed(4)}` +
            (res ? ` style=${res.style_code || "-"} colour=${res.color_code || "-"} barcode=${res.barcode || "-"}` : "") +
            (res?.barcode_unverified ? ` [check digit failed: ${res.barcode_unverified}]` : "") +
            (saved.error ? ` [${saved.error}]` : "")
        );
      }
    }
  }
  console.log(`\nThis invocation's cost: $${thisCost.toFixed(4)}`);
}

// ---------- scoring ----------
const norm = (v: string) => v.toLowerCase().replace(/\s+/g, "");
type Score = "right" | "wrong" | "invented" | "skip";
function scoreField(expected: Expected, returned: string, isStatus: boolean): Score {
  if (expected === "skip") return "skip";
  if (isStatus) return norm(String(expected)) === norm(returned) ? "right" : "wrong";
  if (expected === null) return returned.trim() ? "invented" : "right";
  const list = Array.isArray(expected) ? expected : [expected];
  return list.some((e) => norm(e) === norm(returned)) ? "right" : "wrong";
}

interface ItemScore {
  item: Item;
  result: LabelReadResult | null;
  error?: string;
  scores: Record<Field, Score>;
  returned: Record<Field, string>;
  cost: number;
  ms: number;
  escalated?: boolean;
}
function scoreItem(item: Item, result: LabelReadResult | null, saved: { cost: number; ms: number; error?: string }): ItemScore {
  const scores = {} as Record<Field, Score>;
  const returned = {} as Record<Field, string>;
  for (const f of FIELDS) {
    returned[f] = result ? String((result as any)[f] ?? "") : saved.error ? "(error)" : "";
    scores[f] = result || item[f] === "skip" ? scoreField(item[f] as Expected, returned[f], f === "status") : "wrong";
  }
  return { item, result, error: saved.error, scores, returned, cost: saved.cost, ms: saved.ms };
}

// What api/label-read.ts returns for a saved reply.
const endpointResult = (s: SavedItem) => (s.raw ? applyBarcodeChecks(normalizeLabelResult(s.raw), s.raw) : null);

interface ScoredRun {
  name: string;
  run: number; // 1-based within this name
  complete: boolean;
  items: ItemScore[];
}
const current = store.runs.filter((r) => r.prompt === PROMPT_ID);
const skippedOld = store.runs.length - current.length;
const scoredRuns: ScoredRun[] = [];
for (const model of ALL_MODELS) {
  current
    .filter((r) => r.model === model)
    .forEach((r, i) => {
      const its = items.filter((it) => r.items[it.id]).map((it) => scoreItem(it, endpointResult(r.items[it.id]), r.items[it.id]));
      scoredRuns.push({ name: model, run: i + 1, complete: its.length === items.length, items: its });
    });
}

// Escalation (no extra calls): each Haiku run combined with the Opus run.
// Escalate only when Haiku saw other codes but returned no style code and no
// valid barcode, or rejected a barcode — never brand_only, care_only, not_a_tag.
const NO_ESCALATION = ["brand_only", "care_only", "not_a_tag"];
function needsEscalation(r: LabelReadResult | null): boolean {
  if (!r) return true; // no usable reply at all
  if (NO_ESCALATION.includes(r.status)) return false;
  return (
    (r.other_codes.length > 0 && !r.style_code && !r.barcode) ||
    r.conflicts.includes("barcode")
  );
}
const firstRuns = scoredRuns.filter((r) => r.name === ESC_FIRST && r.complete);
const secondRuns = scoredRuns.filter((r) => r.name === ESC_SECOND && r.complete);
for (let i = 0; secondRuns.length && i < firstRuns.length; i++) {
  const second = secondRuns[Math.min(i, secondRuns.length - 1)];
  const its = firstRuns[i].items.map((h, k) => {
    const s = second.items[k];
    if (!needsEscalation(h.result)) return { ...h, escalated: false };
    return { ...s, cost: h.cost + s.cost, ms: h.ms + s.ms, escalated: true };
  });
  scoredRuns.push({ name: ESC_NAME, run: i + 1, complete: true, items: its });
}

// ---------- per-run metrics ----------
type Counts = { right: number; scored: number };
interface RunMetrics {
  acc: Record<Field, Counts>;
  invented: number;
  wrongBarcodes: number; // a barcode returned (after checks) that is not the right one
  checkFailures: { item: string; read: string }[];
  costPerItem: number;
  msPerItem: number;
  escalatedShare: number;
  errors: number;
}
function metrics(r: ScoredRun): RunMetrics {
  const acc = {} as Record<Field, Counts>;
  for (const f of FIELDS) {
    const scored = r.items.filter((x) => x.scores[f] !== "skip");
    acc[f] = { right: scored.filter((x) => x.scores[f] === "right").length, scored: scored.length };
  }
  const n = r.items.length || 1;
  return {
    acc,
    invented: r.items.reduce((k, x) => k + FIELDS.filter((f) => x.scores[f] === "invented").length, 0),
    wrongBarcodes: r.items.filter((x) => x.result?.barcode && (x.scores.barcode === "wrong" || x.scores.barcode === "invented")).length,
    checkFailures: r.items.filter((x) => x.result?.barcode_unverified).map((x) => ({ item: x.item.id, read: x.result!.barcode_unverified })),
    costPerItem: r.items.reduce((k, x) => k + x.cost, 0) / n,
    msPerItem: r.items.reduce((k, x) => k + x.ms, 0) / n,
    escalatedShare: r.items.filter((x) => x.escalated).length / n,
    errors: r.items.filter((x) => x.error).length,
  };
}

const NAMES = [...ALL_MODELS, ESC_NAME];
interface Agg {
  name: string;
  runs: number;
  m: RunMetrics[];
}
const aggs: Agg[] = NAMES.map((name) => ({
  name,
  runs: scoredRuns.filter((r) => r.name === name && r.complete).length,
  m: scoredRuns.filter((r) => r.name === name && r.complete).map(metrics),
})).filter((a) => a.runs > 0);

const rate = (c: Counts) => (c.scored ? c.right / c.scored : 0);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const p = (x: number) => `${Math.round(x * 100)}%`;
function fieldAvg(a: Agg, f: Field): number {
  return avg(a.m.map((m) => rate(m.acc[f])));
}
function fieldCell(a: Agg, f: Field, withRange: boolean): string {
  const rates = a.m.map((m) => rate(m.acc[f]));
  const scored = a.m[0].acc[f].scored;
  const base = `${p(avg(rates))}`;
  if (!withRange || a.runs < 2) return `${base} (of ${scored})`;
  return `${base} (${p(Math.min(...rates))}–${p(Math.max(...rates))}, of ${scored})`;
}
const perRun = (xs: number[]) => (xs.length > 1 ? `${xs.join(" / ")}` : `${xs[0]}`);

// ---------- recommendation ----------
const baseAgg = aggs.find((a) => a.name === BASELINE);
let recommendation: string;
if (!baseAgg) {
  recommendation = `No recommendation: no complete ${BASELINE} run with the current prompt.`;
} else {
  const avgCost = (a: Agg) => avg(a.m.map((m) => m.costPerItem));
  const qualifying = aggs
    .filter((a) => a.m.every((m) => m.invented === 0 && m.errors === 0))
    .filter((a) => KEY_FIELDS.every((f) => fieldAvg(a, f) >= fieldAvg(baseAgg, f) - 1e-9))
    .sort((a, b) => avgCost(a) - avgCost(b));
  const shortfalls = aggs
    .filter((a) => a.name !== BASELINE)
    .map((a) => {
      const s = KEY_FIELDS.filter((f) => fieldAvg(a, f) < fieldAvg(baseAgg, f) - 1e-9)
        .map((f) => `${f} ${p(fieldAvg(a, f))} vs ${p(fieldAvg(baseAgg, f))}`);
      const inv = a.m.reduce((k, m) => k + m.invented, 0);
      if (inv) s.push(`${inv} invented value(s) across runs`);
      const err = a.m.reduce((k, m) => k + m.errors, 0);
      if (err) s.push(`${err} reply(ies) not valid JSON across runs`);
      return s.length ? `${a.name}: ${s.join(", ")}` : `${a.name}: meets the rule`;
    })
    .join("; ");
  if (qualifying.length && qualifying[0].name !== BASELINE) {
    const q = qualifying[0];
    recommendation =
      `**${q.name}**: the cheapest option with average accuracy equal to or better than ${BASELINE} on ` +
      `${KEY_FIELDS.join(", ")} and zero invented values in every run ($${avgCost(q).toFixed(4)} per item). ` +
      `All options: ${shortfalls}.`;
  } else {
    recommendation = `**Keep ${BASELINE}**: no cheaper option meets the rule. ${shortfalls}.`;
  }
}

// ---------- write results ----------
const L: string[] = [];
const calls = current.reduce((k, r) => k + Object.keys(r.items).length, 0);
const spent = current.reduce((k, r) => k + Object.values(r.items).reduce((a, x) => a + x.cost, 0), 0);
L.push("# Label read v2: model comparison");
L.push("");
L.push(`Generated: ${new Date().toISOString()} · ${items.length} items (${items.reduce((n, i) => n + i.photos.length, 0)} photos) · answer key \`${KEY_FILE}\` (corrected 2026-11-30) · prompt fingerprint \`${PROMPT_ID}\` · Brief A section 4.`);
L.push(`Prices per million tokens (input / output), checked ${MODEL_PRICES_CHECKED}: ` +
  ALL_MODELS.map((m) => `${m} $${(MODEL_PRICES[m].input * 1e6).toFixed(2)} / $${(MODEL_PRICES[m].output * 1e6).toFixed(2)}`).join(" · ") + ".");
L.push("");
L.push(`Scored runs (current prompt, raw replies in \`${RAW_FILE}\`): ` +
  ALL_MODELS.map((m) => `${m} ×${current.filter((r) => r.model === m).length}`).join(", ") +
  ` · ${calls} calls · $${spent.toFixed(4)}.` +
  (skippedOld ? ` ${skippedOld} saved run(s) made with an older prompt are not scored.` : "") +
  (stoppedForBudget ? ` **Last invocation stopped early: budget $${BUDGET_USD} passed.**` : ""));
L.push("Every row is scored on exactly what `api/label-read.ts` returns: the model reply, the server status rules, and the server checks (barcode check digit; barcode/style-code colour cross-check). " +
  "Photos shrunk like the app does (longest side 2000 px, JPEG 85%). temperature 0 on claude-opus-4-5; the 5.5 models reject a temperature setting, so they run at their default and vary between runs.");
L.push("");
L.push(`Escalation row: ${ESC_FIRST} first; ${ESC_SECOND}'s result for the same item is used instead only when Haiku's result has other codes but no style code and no valid barcode, or a barcode conflict. ` +
  `Never escalated: brand_only, care_only, not_a_tag. Each Haiku run is combined with the ${ESC_SECOND} run (from the saved runs, no extra calls). Cost per item = Haiku's cost + ${ESC_SECOND}'s cost on escalated items.`);
L.push("");
L.push("Scoring: compare ignoring case and spaces; a field expected empty that comes back filled = invented (counts as wrong); `skip` fields are not scored. " +
  "Accuracy = average across runs, with the range (lowest–highest run) for the two lookup keys. \"Wrong barcodes\" = a barcode returned after the checks that is not the right one (missing barcodes are not counted here).");
L.push("");
L.push("## Summary");
L.push("");
L.push("| Model | Runs | barcode | style_code | color_code | size_printed | status | Invented (per run) | Wrong barcodes after checks (per run) | Errors: no valid reply (per run) | Escalated | Avg time / item | Avg cost / item |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const a of aggs) {
  L.push(
    `| ${a.name} | ${a.runs} | ${fieldCell(a, "barcode", true)} | ${fieldCell(a, "style_code", true)} | ` +
      `${fieldCell(a, "color_code", false)} | ${fieldCell(a, "size_printed", false)} | ${fieldCell(a, "status", false)} | ` +
      `${perRun(a.m.map((m) => m.invented))} | ${perRun(a.m.map((m) => m.wrongBarcodes))} | ${perRun(a.m.map((m) => m.errors))} | ` +
      `${a.name === ESC_NAME ? p(avg(a.m.map((m) => m.escalatedShare))) + " of items" : "–"} | ` +
      `${(avg(a.m.map((m) => m.msPerItem)) / 1000).toFixed(1)} s | $${avg(a.m.map((m) => m.costPerItem)).toFixed(4)} |`
  );
}
L.push("");
L.push("## Recommendation");
L.push("");
L.push(recommendation);
L.push("");
L.push("Rule (Brief A): the cheapest model with equal or better accuracy than today's (claude-opus-4-5) on style_code, color_code, barcode and size, and zero invented values. Applied to average accuracy across runs. claude-opus-4-5 ran once, so its numbers carry the same run-to-run uncertainty as a single run of the others.");
L.push("");
L.push("## Barcodes rejected by the checks");
L.push("");
L.push("Not returned as `barcode`: the digits went to `barcode_unverified` and `barcode` was added to `conflicts`. " +
  "Reason: check digit failed, or a valid barcode carrying the style code's MODEL+FABRIC at positions 2–8 that is not 14 digits long.");
L.push("");
L.push("| Model | Run | Item | Digits read | Expected | Reason |");
L.push("|---|---|---|---|---|---|");
let anyFail = false;
for (const r of scoredRuns.filter((x) => x.name !== ESC_NAME)) {
  for (const x of r.items.filter((y) => y.result?.barcode_unverified)) {
    anyFail = true;
    const e = x.item.barcode;
    const u = x.result!.barcode_unverified;
    const reason = gtinCheckDigitValid(u) ? "length (not 14 digits)" : "check digit";
    L.push(`| ${r.name} | ${r.run} | ${x.item.id} | ${u} (${u.length} digits) | ${e === null ? "(empty)" : Array.isArray(e) ? e.join(" or ") : e} | ${reason} |`);
  }
}
if (!anyFail) L.push("| – | – | – | none | – | – |");
L.push("");
L.push("## Misses by item (after checks)");
L.push("");
L.push("Each cell: number of runs wrong, then what was returned (· separates runs). Empty cell = right in every run.");
L.push("");
L.push("| Item | Field | Expected | " + aggs.map((a) => a.name).join(" | ") + " |");
L.push("|---|---|---|" + aggs.map(() => "---|").join(""));
for (const item of items) {
  for (const f of FIELDS) {
    const cells = aggs.map((a) => {
      const xs = scoredRuns.filter((r) => r.name === a.name && r.complete).map((r) => r.items.find((x) => x.item.id === item.id)!);
      const bad = xs.filter((x) => x.scores[f] === "wrong" || x.scores[f] === "invented");
      if (!bad.length) return "";
      return `${bad.length}/${xs.length}: ${bad.map((x) => x.returned[f] || "(empty)").join(" · ")}`;
    });
    if (cells.some((c) => c)) {
      const e = item[f];
      L.push(`| ${item.id} | ${f} | ${e === null ? "(empty)" : Array.isArray(e) ? e.join(" or ") : e} | ${cells.join(" | ")} |`);
    }
  }
}
L.push("");
L.push("## Per run");
L.push("");
L.push("| Model | Run | " + FIELDS.join(" | ") + " | Invented | Wrong barcodes | Escalated | Cost / item |");
L.push("|---|---|" + FIELDS.map(() => "---|").join("") + "---|---|---|---|");
for (const r of scoredRuns.filter((x) => x.complete)) {
  const m = metrics(r);
  L.push(
    `| ${r.name} | ${r.run} | ` + FIELDS.map((f) => `${m.acc[f].right}/${m.acc[f].scored}`).join(" | ") +
      ` | ${m.invented} | ${m.wrongBarcodes} | ${r.name === ESC_NAME ? p(m.escalatedShare) : "–"} | $${m.costPerItem.toFixed(4)} |`
  );
}
const escRuns = scoredRuns.filter((r) => r.name === ESC_NAME);
if (escRuns.length) {
  L.push("");
  L.push(`Items escalated to ${ESC_SECOND}, per Haiku run: ` +
    escRuns.map((r) => `run ${r.run}: ${r.items.filter((x) => x.escalated).map((x) => x.item.id).join(", ") || "none"}`).join(" · "));
}
L.push("");
writeFileSync(OUT_FILE, L.join("\n"));
console.log(`Results written to ${OUT_FILE} (${current.length} scored runs, prompt ${PROMPT_ID}).`);
