// Helper for scripts/db-guards-test.mjs (section 3c): runs the real deferred
// lookup (runAutoLookup, trigger "deferred", as the daily cron does) for one
// user and one item id, in-process, with the service key.
// Prints one line: {"status":"ok","outcome":"...","blocked":N}
//
// Network: only the DEV Supabase address is reached; img.rls-test.example
// answers as an image (picture link check). Everything else is refused and
// counted. The test blanks FIRECRAWL_API_KEY and ANTHROPIC_API_KEY: no paid
// call can happen.
// Inputs (environment, never printed): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// DEFERRED_TEST_USER, DEFERRED_TEST_ITEM.

const supabaseHost = new URL(String(process.env.SUPABASE_URL)).host;
const realFetch = globalThis.fetch;
let blocked = 0;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (url.host === supabaseHost) return realFetch(input, init);
  if (url.host === "img.rls-test.example") {
    return new Response(null, { status: 200, headers: { "content-type": "image/jpeg" } });
  }
  blocked++;
  throw new Error("network blocked in test: " + url.host);
}) as any;

const { getAdminClient } = await import("../../api/_lib/gate.ts");
const { runAutoLookup } = await import("../../api/_lib/lookup/auto.ts");

const admin = getAdminClient();
if (!admin) {
  console.log(JSON.stringify({ status: "no_admin" }));
} else {
  const outcome = await runAutoLookup(
    admin,
    String(process.env.DEFERRED_TEST_USER ?? ""),
    String(process.env.DEFERRED_TEST_ITEM ?? ""),
    "deferred"
  );
  console.log(JSON.stringify({ status: "ok", outcome, blocked }));
}
