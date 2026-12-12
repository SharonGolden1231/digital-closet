// Helper for scripts/rls-two-account-test.mjs: calls the real api/items.ts
// handler in-process as a given user (PATCH, or ITEMS_TEST_METHOD=POST), and
// prints {"status": N} only.
// Inputs come from environment variables set by the test (never printed):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_PUBLISHABLE_KEY,
//   ITEMS_TEST_TOKEN (the caller's access token), ITEMS_TEST_BODY (JSON body).

import handler from "../api/items.ts";

let body: unknown = {};
try {
  body = JSON.parse(process.env.ITEMS_TEST_BODY ?? "{}");
} catch {
  body = {};
}

const req = {
  method: process.env.ITEMS_TEST_METHOD === "POST" ? "POST" : "PATCH",
  headers: { authorization: `Bearer ${process.env.ITEMS_TEST_TOKEN ?? ""}` },
  query: {},
  body,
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
