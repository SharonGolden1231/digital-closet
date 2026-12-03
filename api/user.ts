// Signed-in account routes. /api/account and /api/profile are rewritten here
// by vercel.json with ?op=<name>. Each part keeps its own verifyUser call:
// account allows a pending deletion, profile does not.
import account from "./_lib/routes/account.js";
import profile from "./_lib/routes/profile.js";

const ROUTES: Record<string, (req: any, res: any) => unknown> = {
  account,
  profile,
};

export default async function handler(req: any, res: any) {
  const op = typeof req.query?.op === "string" ? req.query.op : "";
  const route = Object.prototype.hasOwnProperty.call(ROUTES, op) ? ROUTES[op] : undefined;
  if (!route) return res.status(404).json({ error: "Not found" });
  return route(req, res);
}
