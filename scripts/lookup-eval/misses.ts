// Lookup misses for a manual Google check (Sharon 2026-12-01).
// Run from the repo root:
//   npx --yes tsx scripts/lookup-eval/misses.ts --from 2026-12-01 [--to 2026-12-31]
// Dates are UTC days, both inclusive (--to defaults to today).
//
// Reads the final lookup rows (match_attempts, decode_method 'lookup:result')
// on DEV and writes docs/claude-code-trial/lookup-misses.csv (git-ignored)
// with the items whose result is none, similar or choose. Sharon fills
// google_found (exact / other_colour / same_model / none), google_url,
// renumbered and notes by hand.
//
// Filled from the lookup log (rows written before 2026-12-03 have no page
// references or compositions, so those columns stay empty):
//   page_code         references printed on the best candidate's page
//   name_match        yes / no: the best candidate's product name equals the
//                     name on a page read in the same lookup that shows our
//                     code (a sign the brand renumbered the product)
//   composition_label fabric composition read from the label
//   composition_page  fabric composition on the best candidate's page
//
// Never writes photos or user ids. Timed-out rows (no result yet) are left
// out. SAFETY: refuses to run unless the Supabase URL in .env.local is the
// DEV project. Key values are never printed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { MISS_HEADER, csvLine, missLevel, missRecord } from "./misses-lib.ts";

const DEV_REF = "bkjcipqkmohpjezkybvh";
const OUT_FILE = "docs/claude-code-trial/lookup-misses.csv";
const PAGE = 1000;

function die(msg: string): never {
  console.error("\nSTOPPED: " + msg + "\n");
  process.exit(2);
}
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

// ---------- dates ----------
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const from = arg("--from");
const to = arg("--to") ?? new Date().toISOString().slice(0, 10);
if (!from || !DAY.test(from) || !DAY.test(to)) die("Usage: misses.ts --from YYYY-MM-DD [--to YYYY-MM-DD]");
if (to < from) die("--to is before --from.");
const fromIso = `${from}T00:00:00.000Z`;
const toEnd = new Date(`${to}T00:00:00.000Z`);
toEnd.setUTCDate(toEnd.getUTCDate() + 1);
const toIso = toEnd.toISOString(); // exclusive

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
if (!SUPA_URL.includes(DEV_REF)) die("The Supabase URL in .env.local is NOT the dev project. Refusing to run.");
const admin = createClient(SUPA_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

// ---------- read ----------
// user_id is never selected.
const rows: any[] = [];
for (let start = 0; ; start += PAGE) {
  const { data, error } = await admin
    .from("match_attempts")
    .select("created_at, item_id, brand, decoded_fields, candidate")
    .eq("decode_method", "lookup:result")
    .gte("created_at", fromIso)
    .lt("created_at", toIso)
    .order("created_at", { ascending: true })
    .range(start, start + PAGE - 1);
  if (error) die("match_attempts read failed: " + error.message);
  rows.push(...(data ?? []));
  if (!data || data.length < PAGE) break;
}

// ---------- keep the misses ----------
type Miss = { row: any; level: string };
const misses: Miss[] = [];
for (const r of rows) {
  const level = missLevel(r);
  if (level) misses.push({ row: r, level });
}

// ---------- label composition: from the log, else from the item's label read ----------
const labelComposition = new Map<string, string>();
const needItems = [...new Set(misses.filter((m) => !m.row.decoded_fields?.composition && m.row.item_id).map((m) => m.row.item_id))];
for (let i = 0; i < needItems.length; i += 200) {
  const { data, error } = await admin
    .from("closet_items")
    .select("id, raw_model_output->composition")
    .in("id", needItems.slice(i, i + 200));
  if (error) die("closet_items read failed: " + error.message);
  for (const r of (data ?? []) as any[]) labelComposition.set(r.id, typeof r.composition === "string" ? r.composition : "");
}

// ---------- CSV ----------
const lines = [MISS_HEADER.join(",")];
for (const { row, level } of misses) lines.push(csvLine(missRecord(row, level, labelComposition.get(row.item_id) ?? "")));
writeFileSync(OUT_FILE, lines.join("\n") + "\n");
console.log(`${rows.length} lookup result row(s) from ${from} to ${to}; ${misses.length} miss(es) written to ${OUT_FILE}.`);
