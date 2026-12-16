// Helper for scripts/rls-two-account-test.mjs (section 12, shared catalog):
// as one user, runs the real "Find this item" (api/lookup-item.ts POST) and
// then the real closet read (api/items.ts GET), in-process.
// Prints one line: {"status":{"lookup":N,"get":N},"blocked":N,"get":<GET body>}
//
// Network: only the DEV Supabase address is reached. The test picture host
// (img.rls-test.example) answers as an image, for the picture link check.
// Every other address is refused and counted in "blocked" (a catalog hit
// must need none). FIRECRAWL_API_KEY and ANTHROPIC_API_KEY are blanked by the
// test, so no paid call can happen.
// Inputs (environment, never printed): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// SUPABASE_PUBLISHABLE_KEY, CATALOG_TEST_TOKEN, CATALOG_TEST_ITEM.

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

const { default: lookup } = await import("../../api/lookup-item.ts");
const { default: items } = await import("../../api/items.ts");

const auth = { authorization: `Bearer ${process.env.CATALOG_TEST_TOKEN ?? ""}` };
const call = async (handler: any, req: any) => {
  let status = 0;
  let body: unknown = null;
  const res: any = {
    status(code: number) { status = code; return res; },
    json(b: unknown) { body = b; return res; },
    setHeader() { return res; },
  };
  await handler(req, res);
  return { status, body };
};

const l = await call(lookup, { method: "POST", headers: auth, query: {}, body: { item_id: process.env.CATALOG_TEST_ITEM ?? "" } });
const g = await call(items, { method: "GET", headers: auth, query: {}, body: {} });
console.log(JSON.stringify({ status: { lookup: l.status, get: g.status }, blocked, get: g.body }));
