// Helper for scripts/rls-two-account-test.mjs: calls the real api/lookup-item.ts
// handler in-process as a given user, and prints {"status": N} only.
// Inputs come from environment variables set by the test (never printed):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY,
//   LOOKUP_TEST_TOKEN (the caller's access token), LOOKUP_TEST_ITEM (item id).
// The test sets FIRECRAWL_API_KEY and ANTHROPIC_API_KEY to empty, so no paid
// call can happen even if a check fails.

import handler from "../../api/lookup-item.ts";

const req = {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.LOOKUP_TEST_TOKEN ?? ""}` },
  body: { item_id: process.env.LOOKUP_TEST_ITEM ?? "" },
};
let status = 0;
const res = {
  status(code: number) {
    status = code;
    return this;
  },
  json(_body: unknown) {
    return this;
  },
};
await handler(req, res);
console.log(JSON.stringify({ status }));
