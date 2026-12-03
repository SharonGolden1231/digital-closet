// Signed-in photo routes. /api/tag-scan, /api/label-read and
// /api/classify-item are rewritten here by vercel.json with ?op=<name>.
// Each part runs its own requireUser check with its own endpoint name.
import tagScan from "./_lib/routes/tag-scan.js";
import labelRead from "./_lib/routes/label-read.js";
import classifyItem from "./_lib/routes/classify-item.js";

const ROUTES: Record<string, (req: any, res: any) => unknown> = {
  "tag-scan": tagScan,
  "label-read": labelRead,
  "classify-item": classifyItem,
};

export default async function handler(req: any, res: any) {
  const op = typeof req.query?.op === "string" ? req.query.op : "";
  const route = Object.prototype.hasOwnProperty.call(ROUTES, op) ? ROUTES[op] : undefined;
  if (!route) return res.status(404).json({ error: "Not found" });
  return route(req, res);
}
