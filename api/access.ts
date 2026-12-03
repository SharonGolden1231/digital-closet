// Public sign-up routes (no sign-in). /api/redeem-invite and
// /api/request-access are rewritten here by vercel.json with ?op=<name>.
import redeemInvite from "./_lib/routes/redeem-invite.js";
import requestAccess from "./_lib/routes/request-access.js";

const ROUTES: Record<string, (req: any, res: any) => unknown> = {
  "redeem-invite": redeemInvite,
  "request-access": requestAccess,
};

export default async function handler(req: any, res: any) {
  const op = typeof req.query?.op === "string" ? req.query.op : "";
  const route = Object.prototype.hasOwnProperty.call(ROUTES, op) ? ROUTES[op] : undefined;
  if (!route) return res.status(404).json({ error: "Not found" });
  return route(req, res);
}
