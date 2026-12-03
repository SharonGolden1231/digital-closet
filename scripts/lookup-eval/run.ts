// Reference lookup eval on DEV (Brief B sections 8.4 and 9).
// Run from the repo root:  npx tsx scripts/lookup-eval/run.ts [--only 3964,3968] [--keep-cache]
//
// For each item in scripts/lookup-eval/expected.json:
//   1. builds the item's label data: scripts/label-eval/expected.json (answer
//      key) first; fields the key skips, plus model name, garment type and
//      colours, from the saved Opus run in scripts/label-eval/raw-outputs.json
//      (current prompt only);
//   2. saves it as a closet item of a temporary DEV test user (pilot flag on,
//      so picture links are returned and checked);
//   3. calls the real api/lookup-item.ts handler in-process with that user's
//      token: real Firecrawl and Haiku calls, real writes to DEV;
//   4. reads back the item and its match_attempts rows and scores them.
// Stops before the next item once Firecrawl credits for the whole eval pass
// 150 or model cost passes $2. Removes the test user, its rows and the
// catalog rows it created at the end (--keep-cache keeps the catalog rows).
// Writes docs/claude-code-trial/lookup-eval-results.md.
//
// SAFETY: refuses to run unless the Supabase URL in .env.local is the DEV
// project. Key values are never printed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { LABEL_READ_SYSTEM_PROMPT, LABEL_READ_USER_TEXT, normalizeLabelResult } from "../../api/_lib/label-prompt.ts";
import { applyBarcodeChecks } from "../../api/_lib/label-checks.ts";
import { CATEGORY_EMOJI, COLOR_HEX, DEFAULT_HEX } from "../../api/_lib/closet.ts";
import {
  FIRECRAWL_PRICE_CHECKED,
  FIRECRAWL_USD_PER_CREDIT,
  LOOKUP_MODEL,
  MAX_CREDITS_PER_ITEM,
  MAX_MODEL_CALLS_PER_ITEM,
  TIME_BUDGET_MS,
} from "../../api/_lib/lookup/budget.ts";
import { LEVEL_RANK, type MatchLevel } from "../../api/_lib/lookup/pipeline.ts";
import { colourScore, garmentType, itemPatternFamily, judgeLevel, patternFamily, statedDepartment } from "../../api/_lib/lookup/extract.ts";

const DEV_REF = "bkjcipqkmohpjezkybvh";
const LABEL_KEY = "scripts/label-eval/expected.json";
const LABEL_RAW = "scripts/label-eval/raw-outputs.json";
const LOOKUP_KEY = "scripts/lookup-eval/expected.json";
const OUT_FILE = "docs/claude-code-trial/lookup-eval-results.md";
// Label runs made with the CURRENT label prompt only (same fingerprint as
// scripts/label-eval/run.ts).
const LABEL_PROMPT_ID = createHash("sha256")
  .update(LABEL_READ_SYSTEM_PROMPT + "\n" + LABEL_READ_USER_TEXT)
  .digest("hex")
  .slice(0, 10);
const MAX_EVAL_CREDITS = 150;
const MAX_EVAL_MODEL_USD = 2;

function die(msg: string): never {
  console.error("\nSTOPPED: " + msg + "\n");
  process.exit(2);
}
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

// ---------- environment (.env.local, values never printed) ----------
if (!existsSync(".env.local")) die(".env.local not found. Run this from the repo root.");
const env: Record<string, string> = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m) continue;
  let v = m[2];
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
function pickOne(label: string, re: RegExp): string {
  const names = Object.keys(env).filter((k) => re.test(k) && env[k]);
  const values = [...new Set(names.map((k) => env[k]))];
  if (values.length === 0) die(`No variable for ${label} found in .env.local.`);
  if (values.length > 1) die(`More than one different value for ${label}: ${names.join(", ")}.`);
  return values[0];
}
const SUPA_URL = pickOne("the Supabase URL", /SUPABASE.*URL/i);
const SERVICE = pickOne("the Supabase service key", /(SERVICE_ROLE|SECRET_KEY)/i);
const ANON = pickOne("the Supabase publishable key", /(ANON|PUBLISHABLE)/i);
if (!SUPA_URL.includes(DEV_REF)) die("The Supabase URL in .env.local is NOT the dev project. Refusing to run.");
for (const k of ["FIRECRAWL_API_KEY", "ANTHROPIC_API_KEY"]) {
  if (!(process.env[k] || env[k])) die(`${k} not found in .env.local.`);
  process.env[k] = process.env[k] || env[k];
}
process.env.SUPABASE_URL = SUPA_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE;
process.env.SUPABASE_PUBLISHABLE_KEY = ANON;
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = ANON;
process.env.REQUIRE_AI_CONSENT = "0"; // the temporary user has no consent screen
console.log("Dev-project guard passed.");

// ---------- inputs ----------
type Expected = string[] | string | null;
const labelKey: any[] = JSON.parse(readFileSync(LABEL_KEY, "utf8")).items;
const rawStore = JSON.parse(readFileSync(LABEL_RAW, "utf8"));
const opusRuns = rawStore.runs.filter((r: any) => r.model === "claude-opus-4-5" && r.prompt === LABEL_PROMPT_ID);
if (!opusRuns.length) die(`No saved Opus label run with prompt ${LABEL_PROMPT_ID} in ${LABEL_RAW}.`);
const opusRun = opusRuns[opusRuns.length - 1];
const lookupKey: any[] = JSON.parse(readFileSync(LOOKUP_KEY, "utf8")).items;
const only = arg("--only")?.split(",");
const evalItems = lookupKey.filter((x) => !only || only.includes(x.id));

function fromKey(expected: Expected, read: string): string {
  if (expected === "skip") return read;
  if (expected === null) return "";
  return Array.isArray(expected) ? expected[0] : expected;
}

function itemInput(id: string) {
  const key = labelKey.find((k) => k.id === id);
  const saved = opusRun.items[id];
  if (!key || !saved?.raw) die(`No label data for item ${id}.`);
  const read = applyBarcodeChecks(normalizeLabelResult(saved.raw), saved.raw);
  const brand = fromKey(key.brand, read.brand);
  const category = Object.prototype.hasOwnProperty.call(CATEGORY_EMOJI, read.classification.category) ? read.classification.category : "Top";
  const colour = read.classification.colors[0] || "";
  return {
    label: {
      brand,
      style_code: fromKey(key.style_code, read.style_code),
      color_code: fromKey(key.color_code, read.color_code),
      barcode: fromKey(key.barcode, read.barcode),
      size: fromKey(key.size_printed, read.size_printed),
      model_name: read.model_name,
      category,
      sub_category: read.classification.sub_category,
      category_source: read.classification.category_source,
      colors: read.classification.colors,
      // Empty garment_colour (no fabric visible): the lookup uses colours[0].
      garment_colour: read.garment_colour || read.classification.colors[0] || "",
      pattern: read.classification.pattern || "",
      department: statedDepartment((read.other_codes ?? []).flatMap((c: any) => [String(c?.label ?? ""), String(c?.value ?? "")])),
      garment_colour_from: read.garment_colour ? "label photo" : "classification colour (fallback: no fabric visible)",
    },
    row: {
      name: `lookup eval ${id}`,
      ingestion_channel: "tag",
      display_image_source: "emoji",
      emoji: CATEGORY_EMOJI[category],
      color_hex: COLOR_HEX[colour] ?? DEFAULT_HEX,
      is_complete: false,
      brand: brand || null,
      brand_source: brand ? "label" : null,
      category,
      subcategory: read.classification.sub_category || null,
      category_source: read.classification.category_source,
      style_code: fromKey(key.style_code, read.style_code) || null,
      color_code: fromKey(key.color_code, read.color_code) || null,
      barcode: fromKey(key.barcode, read.barcode) || null,
      size: fromKey(key.size_printed, read.size_printed) || null,
      color_names: read.classification.colors,
      raw_model_output: read,
    },
  };
}

// ---------- optional trace (--trace <file>): every Firecrawl call and model
// answer, recorded in this process only (request bodies and answers, never
// headers or keys) ----------
const TRACE_FILE = arg("--trace");
type TraceEvent =
  | { kind: "search"; query: string; results: { url: string; title: string; description: string }[]; credits: unknown }
  | { kind: "read"; url: string; status: number; finalUrl: string; title: string; markdown: string; ogImage: string }
  | { kind: "model"; system: string; text: string };
let trace: TraceEvent[] = [];
if (TRACE_FILE) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const resp = await realFetch(input, init);
    const url = String(typeof input === "string" ? input : input?.url ?? "");
    if (url.startsWith("https://api.firecrawl.dev/")) {
      try {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const json: any = await resp.clone().json();
        if (url.endsWith("/search")) {
          const web = Array.isArray(json?.data?.web) ? json.data.web : Array.isArray(json?.data) ? json.data : [];
          trace.push({ kind: "search", query: body.query, credits: json?.creditsUsed, results: web.map((r: any) => ({ url: String(r?.url ?? ""), title: String(r?.title ?? ""), description: String(r?.description ?? "") })) });
        } else {
          const md = json?.data?.metadata ?? {};
          const og = Array.isArray(md.ogImage) ? md.ogImage[0] : md.ogImage ?? "";
          trace.push({ kind: "read", url: body.url, status: Number(md.statusCode) || resp.status, finalUrl: String(md.url ?? md.sourceURL ?? body.url), title: String(md.title ?? md.ogTitle ?? ""), markdown: String(json?.data?.markdown ?? ""), ogImage: typeof og === "string" ? og : "" });
        }
      } catch { /* trace only */ }
    }
    return resp;
  }) as any;
  const Anthropic: any = (await import("@anthropic-ai/sdk")).default;
  const proto = Anthropic.Messages.prototype;
  const realCreate = proto.create;
  proto.create = async function (this: any, params: any, ...rest: any[]) {
    const r = await realCreate.call(this, params, ...rest);
    trace.push({ kind: "model", system: String(params?.system ?? "").split("\n")[0], text: (r?.content ?? []).map((c: any) => c?.text ?? "").join("") });
    return r;
  };
}
const traceOut: string[] = [];
function writeTrace(id: string, label: any, rows: any[], item: any) {
  const T = traceOut;
  T.push(`## Trace ${id}`, "", "Label data: " + "`" + JSON.stringify(label) + "`", "");
  const pages = new Map<string, any>();
  for (const e of trace) if (e.kind === "read") pages.set(e.url, e);
  const extracted = new Map<string, any>();
  for (const e of trace) {
    if (e.kind === "model" && e.system.startsWith("You read the text")) {
      try {
        const j = JSON.parse(e.text.slice(e.text.indexOf("{"), e.text.lastIndexOf("}") + 1));
        for (const p of j.pages ?? []) extracted.set(String(p.url ?? ""), p);
      } catch { /* not JSON */ }
    }
  }
  let step = 0;
  for (const e of trace) {
    step++;
    if (e.kind === "search") {
      T.push(`### ${step}. Search: \`${e.query}\` → ${e.results.length} results (credits ${e.credits ?? "?"})`, "");
      e.results.forEach((r, i) => T.push(`${i + 1}. ${r.url}  \n   **${r.title.replace(/\|/g, "/")}** — ${r.description.replace(/\s+/g, " ").slice(0, 220)}`));
      T.push("");
    } else if (e.kind === "read") {
      T.push(`### ${step}. Read: ${e.url}`, "", `status ${e.status} · final ${e.finalUrl} · title "${e.title}" · ${e.markdown.length} chars`, "");
    } else {
      T.push(`### ${step}. Model (${e.system.slice(0, 40)}…)`, "", "```json", e.text.slice(0, 3000), "```", "");
    }
  }
  T.push("### Page verdicts (current rules, from the pages and model answers above)", "");
  for (const [url, p] of pages) {
    const page = { url, finalUrl: p.finalUrl, statusCode: p.status, markdown: p.markdown, title: p.title, ogImage: p.ogImage, refused: false };
    const m = extracted.get(p.finalUrl) ?? extracted.get(url) ?? [...extracted.values()].find((x: any) => String(x.url ?? "").split("?")[0] === p.finalUrl.split("?")[0]);
    const ex = m
      ? { url, single_listing: m.single_listing === true, product_name: m.product_name ?? "", brand: m.brand ?? "", category: m.category ?? "", sub_category: m.sub_category ?? "", colour: m.colour ?? "", references: m.references ?? [], main_image_url: m.main_image_url ?? "", features: { neckline: "", sleeves: "", length: "", fabric: "", colour: "", ...(m.features ?? {}) } }
      : null;
    const j = p.status === 200 && p.markdown ? judgeLevel(label, page as any, ex as any, {}) : { level: "none", reason: `not read (status ${p.status})` };
    T.push(`- ${url} → **${j.level}**: ${j.reason}${ex ? ` · page says: "${ex.product_name}", ${ex.sub_category || ex.category || "no type"}, colour "${ex.colour || ex.features.colour || "-"}"` : ""}`);
  }
  T.push("", "### match_attempts rows", "");
  for (const r of rows) T.push(`- ${r.decode_method} · ${r.search_query ?? "–"} · \`${JSON.stringify(r.candidate).slice(0, 600)}\``);
  T.push("", `Item after lookup: match_level ${item?.match_level}, review_status ${item?.review_status}, category ${item?.category}/${item?.subcategory} (${item?.category_source})`, "");
}

// --fc-credits: read the team's remaining Firecrawl credits before and after
// each item (3 s after it, billing lags), to compare real billing with what
// the lookup counted (e.g. failed reads). Key never printed.
const FC_CREDITS = process.argv.includes("--fc-credits");
async function fcRemaining(): Promise<number | null> {
  try {
    const r = await fetch("https://api.firecrawl.dev/v2/team/credit-usage", { headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` } });
    const n = Number((await r.json())?.data?.remainingCredits);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
const accountBilled = new Map<string, number | null>();

// ---------- run ----------
const admin = createClient(SUPA_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const { default: handler } = await import("../../api/lookup-item.ts");

interface Outcome {
  id: string;
  key: any;
  label: any;
  http: number;
  body: any;
  item: any;
  rows: any[];
  credits: number;
  modelCalls: number;
  modelUsd: number;
  firecrawlUsd: number;
  ms: number;
  error?: string;
}
const outcomes: Outcome[] = [];
let totalCredits = 0;
let totalModelUsd = 0;
let stoppedFor = "";
let userId = "";
const catalogIds = new Set<string>();

try {
  const email = `lookup-eval-${Date.now()}@example.com`;
  const password = randomUUID() + "Aa1!";
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) die("createUser failed: " + created.error.message);
  userId = created.data.user.id;
  const userDb = createClient(SUPA_URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const signIn = await userDb.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error("sign-in failed: " + signIn.error.message);
  const token = signIn.data.session!.access_token;
  const pilot = await admin.from("profiles").update({ web_image_pilot: true }).eq("id", userId);
  if (pilot.error) throw new Error("pilot flag failed: " + pilot.error.message);

  for (const ev of evalItems) {
    if (totalCredits > MAX_EVAL_CREDITS || totalModelUsd > MAX_EVAL_MODEL_USD) {
      stoppedFor = totalCredits > MAX_EVAL_CREDITS ? `Firecrawl credits passed ${MAX_EVAL_CREDITS}` : `model cost passed $${MAX_EVAL_MODEL_USD}`;
      console.log(`STOP: ${stoppedFor}.`);
      break;
    }
    const { label, row } = itemInput(ev.id);
    const ins = await admin.from("closet_items").insert({ ...row, user_id: userId }).select("id").single();
    if (ins.error) throw new Error(`insert ${ev.id} failed: ${ins.error.message}`);
    const itemId = ins.data.id;

    const fcBefore = FC_CREDITS ? await fcRemaining() : null;
    const started = Date.now();
    let http = 0;
    let body: any = null;
    let error: string | undefined;
    try {
      await handler(
        { method: "POST", headers: { authorization: `Bearer ${token}` }, body: { item_id: itemId } },
        {
          status(c: number) { http = c; return this; },
          json(b: unknown) { body = b; return this; },
        }
      );
    } catch (e: any) {
      error = e?.message ?? String(e);
    }
    const ms = Date.now() - started;
    if (FC_CREDITS) {
      await new Promise((r) => setTimeout(r, 3_000));
      const fcAfter = await fcRemaining();
      accountBilled.set(ev.id, fcBefore !== null && fcAfter !== null ? fcBefore - fcAfter : null);
    }
    const item =(await admin.from("closet_items").select("*").eq("id", itemId).single()).data;
    const rows = (await admin.from("match_attempts").select("*").eq("item_id", itemId).order("created_at")).data ?? [];
    if (item?.catalog_id) catalogIds.add(item.catalog_id);
    const result = rows.find((r: any) => r.decode_method === "lookup:result");
    const credits = Number(result?.candidate?.credits_used ?? 0);
    const modelCalls = Number(result?.candidate?.model_calls ?? 0);
    const modelUsd = rows
      .filter((r: any) => r.candidate?.extract || r.decode_method === "lookup:compare")
      .reduce((k: number, r: any) => k + Number(r.cost_usd), 0);
    totalCredits += credits;
    totalModelUsd += modelUsd;
    outcomes.push({ id: ev.id, key: ev, label, http, body, item, rows, credits, modelCalls, modelUsd, firecrawlUsd: credits * FIRECRAWL_USD_PER_CREDIT, ms, error });
    if (TRACE_FILE) {
      writeTrace(ev.id, label, rows, item);
      trace = [];
    }
    console.log(
      `${ev.id.padEnd(10)} http ${http} level=${item?.match_level ?? "-"} status=${item?.review_status ?? "-"} ` +
        `stage=${result?.candidate?.stage_found ?? "-"} credits=${credits} model=${modelCalls} ${(ms / 1000).toFixed(1)}s` +
        (error ? ` ERROR ${error}` : "")
    );
  }
} catch (e: any) {
  stoppedFor = stoppedFor || `error: ${e?.message ?? e}`;
  console.error("Eval error:", e?.message ?? e);
} finally {
  if (userId) {
    const del = await admin.auth.admin.deleteUser(userId);
    console.log(del.error ? `Could not delete test user: ${del.error.message}` : "Deleted the temporary test user and its items/logs.");
  }
  if (catalogIds.size && !process.argv.includes("--keep-cache")) {
    const r = await admin.from("product_catalog").delete().in("id", [...catalogIds]);
    console.log(r.error ? `Could not delete catalog rows: ${r.error.message}` : `Deleted ${catalogIds.size} catalog row(s) made by the eval.`);
  }
}

// ---------- scoring ----------
function verdict(o: Outcome): { v: string; wrong: boolean } {
  const level = (o.item?.match_level ?? "none") as MatchLevel;
  if (o.key.skip) {
    return o.credits === 0 && o.modelCalls === 0 ? { v: "ok (skipped, 0 credits)", wrong: false } : { v: "WRONG: should be skipped at zero cost", wrong: true };
  }
  if (o.http !== 200) return { v: `no result (http ${o.http})`, wrong: false };
  if ((o.key.never ?? []).includes(level)) return { v: `WRONG: ${level} is never allowed here`, wrong: true };
  if (o.key.levels.includes(level)) {
    if (o.key.review_status && !o.key.review_status.includes(o.item?.review_status)) {
      return { v: `miss (review status ${o.item?.review_status})`, wrong: false };
    }
    if (o.key.first_candidate_contains) {
      const first = (result(o).candidates ?? [])[0];
      const text = `${first?.name ?? ""} ${first?.url ?? ""} ${first?.colour ?? ""}`.toLowerCase();
      if (!text.includes(o.key.first_candidate_contains.toLowerCase())) {
        return { v: `miss (first candidate is not "${o.key.first_candidate_contains}")`, wrong: false };
      }
    }
    return { v: "as expected", wrong: false };
  }
  const top = Math.max(...o.key.levels.map((l: MatchLevel) => LEVEL_RANK[l]));
  return LEVEL_RANK[level] > top
    ? { v: `HIGHER than expected (${level}): check the evidence`, wrong: false }
    : { v: `miss (${level}) · ${missCause(o)}`, wrong: false };
}
// A miss is the provider's when a Firecrawl read failed and stayed failed
// after the retry; otherwise it is our logic (search, rules, extract).
function missCause(o: Outcome): string {
  const r = result(o);
  const pe: any[] = (r.provider_errors ?? []).filter((e: any) => !e.recovered);
  if (pe.length) return `provider_error (${pe.map((e) => `${host(e.url)} ${e.status}${e.code ? " " + e.code : ""}`).join(", ")})`;
  return `our logic${r.extract_failed ? ` (extract_failed ${r.extract_failed})` : ""}`;
}
const tokens = (o: Outcome) => {
  const r = result(o);
  const ex = o.rows.filter((x: any) => x.candidate?.extract);
  return {
    input: Number(r.model_input_tokens ?? 0),
    output: Number(r.model_output_tokens ?? 0),
    extractCalls: ex.length,
    extractOutput: ex.reduce((k: number, x: any) => k + Number(x.candidate?.output_tokens ?? 0), 0),
  };
};
function factCheck(o: Outcome): string {
  const f = o.key.facts;
  if (!f || !o.item) return "–";
  const out: string[] = [];
  if (f.brand) {
    const b = String(o.item.brand ?? "");
    const ok = f.brand.some((x: string) => b.toLowerCase().includes(x.toLowerCase()));
    out.push(`brand ${ok ? "✓" : "✗"} "${b || "(empty)"}" (${o.item.brand_source ?? "-"})`);
  }
  if (f.category) {
    const ok =
      o.item.category === f.category &&
      (!f.sub_category || String(o.item.subcategory ?? "").toLowerCase().includes(f.sub_category.toLowerCase()));
    out.push(`category ${ok ? "✓" : "✗"} ${o.item.category}/${o.item.subcategory ?? "-"} (${o.item.category_source ?? "-"})`);
  }
  return out.join("; ");
}
const result = (o: Outcome) => o.rows.find((r: any) => r.decode_method === "lookup:result")?.candidate ?? {};
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
// Picture delivered: any offered candidate (any level) with a picture.
const STEP_NAME: Record<string, string> = { cache: "cache", direct: "direct", search1: "search 1", read: "search 1", rule9: "rule 9", search2: "search 2", ltk: "ltk (search 1)", dup: "duplicate", variant: "variant" };
const delivered = (o: Outcome) => (result(o).candidates ?? []).filter((c: any) => c.level && c.level !== "none" && c.image_url);
const foundBy = (o: Outcome) => {
  const d = delivered(o);
  return d.length ? [...new Set(d.map((c: any) => STEP_NAME[c.stage] ?? c.stage ?? "?"))].join(", ") : "–";
};
// Firecrawl credits per step (search = 2, read = 1, failed read 0), from the step rows.
const creditSteps = (o: Outcome) => {
  const by = new Map<string, number>();
  for (const r of o.rows) {
    const c = r.candidate ?? {};
    if (r.decode_method === "lookup:result" || c.extract || r.decode_method === "lookup:compare") continue;
    const cr = Math.round(Number(r.cost_usd ?? 0) / FIRECRAWL_USD_PER_CREDIT);
    if (!cr) continue;
    const m = r.decode_method.replace("lookup:", "");
    const step = m === "read" ? `${STEP_NAME[c.stage] ?? c.stage ?? "read"} read` : STEP_NAME[m] ?? m;
    by.set(step, (by.get(step) ?? 0) + cr);
  }
  return [...by].map(([k, v]) => `${k} ${v}`).join(", ") || "none";
};
const linkText = (o: Outcome) => {
  const lc = result(o).link_check ?? [];
  return lc.length ? lc.map((x: any) => `${x.ok ? "ok" : "failed"} ${x.status}`).join(", ") : "–";
};

const OLD_PICS = ["3964", "3972", "3968", "3960", "3965", "3961", "3971", "3973"];
const L: string[] = [];
const n = outcomes.length;
const sum = (f: (o: Outcome) => number) => outcomes.reduce((k, o) => k + f(o), 0);
const wrong = outcomes.filter((o) => verdict(o).wrong);
L.push("# Reference lookup eval (Brief B section 9)");
L.push("");
L.push(`Generated: ${new Date().toISOString()} · DEV · ${n} of ${evalItems.length} items run${stoppedFor ? ` · **stopped: ${stoppedFor}**` : ""}.`);
L.push(`Label data: \`${LABEL_KEY}\` answer key first; key-skipped fields, model name, garment type and colours from the saved claude-opus-4-5 run (prompt \`${LABEL_PROMPT_ID}\`). Each item was saved for a temporary DEV user (pilot flag on) and looked up through the real \`api/lookup-item.ts\` handler.`);
L.push(`Caps per item: ${MAX_CREDITS_PER_ITEM} Firecrawl credits, ${MAX_MODEL_CALLS_PER_ITEM} ${LOOKUP_MODEL} calls, ${TIME_BUDGET_MS / 1000} s. Firecrawl $${FIRECRAWL_USD_PER_CREDIT} per credit (checked ${FIRECRAWL_PRICE_CHECKED}; highest paid-plan rate).`);
L.push("");
L.push("## Summary");
L.push("");
L.push(`- Credits: ${totalCredits} total, ${(totalCredits / (n || 1)).toFixed(2)} per item · model calls: ${sum((o) => o.modelCalls)} · model cost $${totalModelUsd.toFixed(4)}`);
L.push(`- Cost: $${(sum((o) => o.firecrawlUsd) + totalModelUsd).toFixed(4)} total, $${((sum((o) => o.firecrawlUsd) + totalModelUsd) / (n || 1)).toFixed(4)} per item (Firecrawl $${sum((o) => o.firecrawlUsd).toFixed(4)} + model $${totalModelUsd.toFixed(4)})`);
L.push(`- As expected: ${outcomes.filter((o) => verdict(o).v.startsWith("ok") || verdict(o).v === "as expected").length}/${n} · misses: ${outcomes.filter((o) => verdict(o).v.startsWith("miss")).length} · higher than expected (check): ${outcomes.filter((o) => verdict(o).v.startsWith("HIGHER")).length} · **WRONG: ${wrong.length}**${wrong.length ? " (" + wrong.map((o) => o.id).join(", ") + ")" : ""}`);
{
  const misses = outcomes.filter((o) => verdict(o).v.startsWith("miss"));
  const prov = misses.filter((o) => missCause(o).startsWith("provider_error"));
  const t = outcomes.map(tokens);
  const calls = t.reduce((k, x) => k + x.extractCalls, 0);
  const out = t.reduce((k, x) => k + x.extractOutput, 0);
  L.push(`- Misses by cause: our logic ${misses.length - prov.length}${misses.length - prov.length ? " (" + misses.filter((o) => !prov.includes(o)).map((o) => o.id).join(", ") + ")" : ""} · provider_error ${prov.length}${prov.length ? " (" + prov.map((o) => o.id).join(", ") + ")" : ""}`);
  L.push(`- Haiku tokens: input ${t.reduce((k, x) => k + x.input, 0)}, output ${t.reduce((k, x) => k + x.output, 0)} · page-facts calls ${calls}, average output ${calls ? (out / calls).toFixed(0) : "–"} tokens per call · extract_failed on ${outcomes.filter((o) => result(o).extract_failed).map((o) => o.id).join(", ") || "none"}`);
}
{
  const pics = outcomes.filter((o) => delivered(o).length);
  L.push(`- **Pictures delivered: ${pics.length}/${n}** (${pics.map((o) => o.id).join(", ") || "none"}) · **credits per delivered picture: ${pics.length ? (totalCredits / pics.length).toFixed(2) : "–"}**`);
  L.push(`- Compared with the 2026-12-01 run: 51 credits, 8 pictures (3964, 3972, 3968, 3960, 3965, 3961, 3971, 3973), 6.38 credits per picture → now ${totalCredits} credits, ${pics.length} pictures` +
    ` (gained: ${pics.filter((o) => !OLD_PICS.includes(o.id)).map((o) => o.id).join(", ") || "none"}; lost: ${OLD_PICS.filter((id) => outcomes.some((o) => o.id === id) && !pics.some((o) => o.id === id)).join(", ") || "none"})`);
  const none = outcomes.filter((o) => !delivered(o).length && o.credits > 0);
  L.push(`- No picture, credits spent: ${none.map((o) => `${o.id} (${o.credits}: ${creditSteps(o)})`).join("; ") || "none"}`);
}
L.push(`- Cap hit on: ${outcomes.filter((o) => result(o).cap_hit).map((o) => `${o.id} (${result(o).cap_hit === true ? "credits" : result(o).cap_hit})`).join(", ") || "none"} · timeouts (202): ${outcomes.filter((o) => o.http === 202).map((o) => o.id).join(", ") || "none"}`);
L.push("");
L.push("## Per item");
L.push("");
L.push("| Item | Test | Expected | Level reached | Verdict | Picture delivered | Found by | Credits (by step) | Stage found | Review status | Model calls | Cost | Cap hit | Link check | Time | Facts | Source / reason |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const o of outcomes) {
  const r = result(o);
  const cost = o.firecrawlUsd + o.modelUsd;
  const cands: any[] = r.candidates ?? [];
  const source = cands.length > 1
    ? cands.map((c, i) => `${i + 1}. [${host(c.url)}](${c.url}) ${String(c.name || "").replace(/\|/g, "/")}${c.colour ? ` (${c.colour})` : ""}`).join("<br>")
    : r.url ? `[${r.domain}](${r.url}) ${String(r.reason ?? "").replace(/\|/g, "/")}` : `– ${String(r.reason ?? r.error ?? "").replace(/\|/g, "/")}`;
  L.push(
    `| ${o.id} | ${o.key.test} | ${o.key.levels.join(" / ")}${o.key.first_candidate_contains ? ` (first: ${o.key.first_candidate_contains})` : ""} | ${o.item?.match_level ?? "-"} | ${verdict(o).v} | ${delivered(o).length ? "yes" : "no"} | ${foundBy(o)} | ${o.credits} (${creditSteps(o)}) | ${r.stage_found ?? "-"} | ${o.item?.review_status ?? "-"} | ` +
      `${o.modelCalls} | $${cost.toFixed(4)} | ${r.cap_hit || "no"} | ${linkText(o)} | ${(o.ms / 1000).toFixed(1)} s | ${factCheck(o)} | ${source} |`
  );
}
L.push("");
L.push("## Similar / choose candidates");
L.push("");
L.push("Every candidate returned as similar or as one of a choose pair, next to the item. Candidate type and department are what the page states (model read); pattern = pattern words in the product name and colour.");
L.push("");
L.push("| Item | Item type | Item colour | Item pattern | Item department (label) | # | Candidate | Level | Type | Colour | Colour match | Pattern | Department (page) |");
L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
let similarRows = 0;
for (const o of outcomes) {
  const cs: any[] = result(o).candidates ?? [];
  if (!(cs.length > 1 || cs.some((x) => x.level === "similar"))) continue;
  const l = o.label;
  cs.forEach((c, i) => {
    similarRows++;
    const fam = colourScore(l.garment_colour, `${c.colour ?? ""}`);
    L.push(
      `| ${o.id} | ${l.sub_category || l.category} | ${l.garment_colour || "–"} | ${l.pattern || "–"} (${itemPatternFamily(l.pattern || "")}) | ${l.department || "not stated"} | ${i + 1} | [${host(c.url)}](${c.url}) ${String(c.name || "").replace(/\|/g, "/")} | ` +
        `${c.level} | ${c.type || garmentType(c.name || "") || "–"} | ${c.colour || "–"} | ${fam === 2 ? "same colour" : fam === 1 ? "same family" : c.different_colour ? "**different_colour**" : "unknown"} | ${patternFamily(`${c.name || ""} ${c.colour || ""}`)} | ${c.department || "not stated"} |`
    );
  });
}
if (!similarRows) L.push("| – | | | | | | no similar or choose candidate | | | | | | |");
L.push("");
L.push("## Dropped candidates (pages read but not returned)");
L.push("");
L.push("| Item | Page | Says | Level | Why dropped |");
L.push("|---|---|---|---|---|");
let droppedRows = 0;
for (const o of outcomes) {
  for (const c of (result(o).considered ?? []).filter((x: any) => !x.kept || !(result(o).candidates ?? []).some((y: any) => y.url === x.url))) {
    droppedRows++;
    L.push(`| ${o.id} | [${host(c.url)}](${c.url}) | ${String(c.name || "–").replace(/\|/g, "/")} · ${c.type || "–"} · ${c.colour || "–"} · ${c.department || "dept not stated"} | ${c.level} | ${String(c.dropped || (c.kept ? "kept, not in the top 3 / same product as another" : c.reason) || "–").replace(/\|/g, "/")} |`);
  }
}
if (!droppedRows) L.push("| – | | | | none |");
L.push("");
L.push("## Steps per item (match_attempts)");
L.push("");
L.push("| Item | Step | Query / URL | Detail | Cost |");
L.push("|---|---|---|---|---|");
for (const o of outcomes) {
  for (const r of o.rows.filter((x: any) => x.decode_method !== "lookup:result")) {
    const c = r.candidate ?? {};
    const detail = c.extract
      ? `extract ${c.ok ? "ok" : "failed"} (${(c.urls ?? []).length} page(s))`
      : c.kept
        ? `${c.results} results; kept ${(c.kept ?? []).slice(0, 3).map((u: string) => { try { return new URL(u).hostname; } catch { return u; } }).join(", ")}`
        : c.same !== undefined
          ? `same=${c.same} ${(c.differences ?? []).join("; ")}`
          : c.status !== undefined
            ? `status ${c.status}${c.final_url && c.final_url !== c.url ? ` → ${c.final_url}` : ""}`
            : JSON.stringify(c).slice(0, 120);
    L.push(`| ${o.id} | ${r.decode_method.replace("lookup:", "")} | ${String(r.search_query ?? "–").replace(/\|/g, "/").slice(0, 120)} | ${detail.replace(/\|/g, "/")} | $${Number(r.cost_usd).toFixed(4)} |`);
  }
}
L.push("");
L.push("## Label data used");
L.push("");
L.push("| Item | brand | style_code | color_code | barcode | size | model_name | garment colour (from) | pattern | category (source) |");
L.push("|---|---|---|---|---|---|---|---|---|---|");
for (const o of outcomes) {
  const l = o.label;
  L.push(`| ${o.id} | ${l.brand || "–"} | ${l.style_code || "–"} | ${l.color_code || "–"} | ${l.barcode || "–"} | ${l.size || "–"} | ${l.model_name || "–"} | ${l.garment_colour || "–"} (${l.garment_colour_from}) | ${l.pattern || "–"} | ${l.category}/${l.sub_category || "-"} (${l.category_source}) |`);
}
L.push("");
// --json <file>: per-item numbers for the cost check (no keys, no user ids).
const JSON_FILE = arg("--json");
if (JSON_FILE) {
  writeFileSync(
    JSON_FILE,
    JSON.stringify(
      outcomes.map((o) => ({
        id: o.id,
        level: o.item?.match_level ?? null,
        review_status: o.item?.review_status ?? null,
        category: `${o.item?.category ?? ""}/${o.item?.subcategory ?? ""} (${o.item?.category_source ?? ""})`,
        verdict: verdict(o).v,
        wrong: verdict(o).wrong,
        credits: o.credits,
        picture_delivered: delivered(o).length > 0,
        found_by: foundBy(o),
        credit_steps: creditSteps(o),
        account_billed: accountBilled.has(o.id) ? accountBilled.get(o.id) : undefined,
        model_calls: o.modelCalls,
        model_usd: o.modelUsd,
        ...tokens(o),
        provider_errors: result(o).provider_errors ?? [],
        extract_failed: result(o).extract_failed ?? 0,
        cap_hit: result(o).cap_hit ?? false,
        candidates: (result(o).candidates ?? []).map((c: any) => ({ url: c.url, name: c.name, level: c.level, type: c.type, colour: c.colour, type_differs_from_guess: !!c.type_differs_from_guess, reason: c.reason })),
        considered: (result(o).considered ?? []).map((c: any) => ({ url: c.url, name: c.name, level: c.level, type: c.type, reason: c.reason, dropped: c.dropped })),
        ms: o.ms,
      })),
      null,
      2
    )
  );
  console.log(`Per-item JSON written to ${JSON_FILE}.`);
}
if (TRACE_FILE) {
  writeFileSync(TRACE_FILE, "# Lookup trace\n\n" + traceOut.join("\n"));
  console.log(`Trace written to ${TRACE_FILE}.`);
}
if (only && !process.argv.includes("--write-report")) {
  console.log("--only run: results report not overwritten (add --write-report to write it).");
  process.exit(0);
}
writeFileSync(OUT_FILE, L.join("\n"));
console.log(`\nCredits ${totalCredits}, model $${totalModelUsd.toFixed(4)}. Results written to ${OUT_FILE}.`);
