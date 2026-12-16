// Deferred lookups on DEV, by hand (the daily cron only runs in production).
// Run from the repo root:
//
//   npx tsx scripts/lookup-deferred-dev.ts            list the deferred items (no change, no cost)
//   npx tsx scripts/lookup-deferred-dev.ts --run      run ONE wave (up to 4 items) here, like the cron
//                                                    (uses Firecrawl credits and model calls)
//   npx tsx scripts/lookup-deferred-dev.ts --url https://<preview>.vercel.app
//                                                    call a deployed preview's /api/lookup-deferred
//                                                    with CRON_SECRET from .env.local (expect 202),
//                                                    and once without it (expect 401)
//
// SAFETY: refuses to run unless the Supabase URL in .env.local is the DEV
// project. Never prints key values.

import { readFileSync, existsSync } from "node:fs";

const DEV_REF = "bkjcipqkmohpjezkybvh";

function die(msg: string): never {
  console.error("\nSTOPPED: " + msg + "\n");
  process.exit(2);
}

if (!existsSync(".env.local")) die(".env.local not found. Run this from the repo root (C:\\dev\\digital-closet).");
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
  if (values.length === 0) die(`No variable for the Supabase ${label} found in .env.local.`);
  if (values.length > 1) die(`More than one different value for the Supabase ${label}: ${names.join(", ")}.`);
  return values[0];
}
const url = pickOne("URL", /SUPABASE.*URL/i);
const service = pickOne("service-role/secret key", /(SERVICE_ROLE|SECRET_KEY)/i);
if (!url.includes(DEV_REF)) die("The Supabase URL in .env.local is NOT the dev project. Refusing to run.");
console.log("Dev-project guard passed.\n");

// The server code reads these names.
for (const [k, v] of Object.entries(env)) if (process.env[k] === undefined) process.env[k] = v;
process.env.SUPABASE_URL = url;
process.env.SUPABASE_SERVICE_ROLE_KEY = service;

const args = process.argv.slice(2);
const { getAdminClient } = await import("../api/_lib/gate.ts");
const { nextDeferred, runAutoLookup, markDeferred, utcDayStart } = await import("../api/_lib/lookup/auto.ts");
const admin = getAdminClient();
if (!admin) die("Supabase server settings missing.");

const { data: all, error } = await admin
  .from("closet_items")
  .select("id, updated_at")
  .eq("review_status", "deferred")
  .is("deleted_at", null)
  .order("updated_at", { ascending: true });
if (error) die("read failed: " + error.message);
const due = (all ?? []).filter((r: any) => r.updated_at < utcDayStart());
console.log(`Deferred items: ${all?.length ?? 0} (${due.length} from before today UTC, due for the next run)`);
for (const r of all ?? []) console.log(`  ${r.id}  deferred at ${r.updated_at}${r.updated_at < utcDayStart() ? "  (due)" : "  (today: waits for tomorrow)"}`);

if (args.includes("--run")) {
  const wave = await nextDeferred(admin);
  if (!wave.length) {
    console.log("\nNothing due. Done.");
  } else {
    console.log(`\nRunning one wave: ${wave.length} item(s)...`);
    const results = await Promise.all(wave.map((r) => runAutoLookup(admin, r.user_id, r.id, "deferred")));
    for (let i = 0; i < wave.length; i++) {
      if (results[i] === "failed") await markDeferred(admin, wave[i].user_id, wave[i].id);
      console.log(`  ${wave[i].id}: ${results[i]}`);
    }
  }
}

const at = args.indexOf("--url");
if (at >= 0) {
  const base = String(args[at + 1] ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(base)) die("--url must be a https://<name>.vercel.app preview address.");
  const secret = String(env.CRON_SECRET ?? "").trim();
  if (secret.length < 16) die("CRON_SECRET (16+ characters, the preview's value) is not in .env.local.");
  const headers: Record<string, string> = {};
  const bypass = String(env.VERCEL_AUTOMATION_BYPASS_SECRET ?? "").trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  const without = await fetch(`${base}/api/lookup-deferred`, { headers });
  console.log(`\nWithout CRON_SECRET: ${without.status} (expect 401${bypass ? "" : "; 401 can also be Vercel's own protection page"})`);
  const withSecret = await fetch(`${base}/api/lookup-deferred`, { headers: { ...headers, authorization: `Bearer ${secret}` } });
  console.log(`With CRON_SECRET:    ${withSecret.status} (expect 202) ${withSecret.status === 202 ? await withSecret.text() : ""}`);
}
