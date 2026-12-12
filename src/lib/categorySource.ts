// Where a new item's category came from, saved as closet_items.category_source
// (Sharon 2026-12-12):
//   Tag Scan → "label" if the garment type is printed on the label, else "guess"
//   Camera   → "guess"
//   Manual   → "user"
// On the Tag Scan and Camera confirm screens only an actual change of the
// category or type (or a pick when the AI gave none) makes it "user"; saving
// without changing keeps "label" / "guess". Tag Scan "Save without brand" is
// always "user" (the person confirms the type there).
export type CategorySource = "label" | "user" | "guess";

export function categorySourceFor(
  channel: "tag" | "camera" | "manual",
  opts: { aiSource?: string | null; userChanged?: boolean } = {}
): CategorySource {
  if (channel === "manual" || opts.userChanged) return "user";
  if (channel === "tag" && opts.aiSource === "label") return "label";
  return "guess";
}
