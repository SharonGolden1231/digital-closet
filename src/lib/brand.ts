// Items saved without a brand store the text "Unknown". Treat it (any case)
// as no brand wherever a brand is shown, searched or matched.
export function realBrand(value: string | null | undefined): string {
  const b = (value || "").trim();
  return b.toLowerCase() === "unknown" ? "" : b;
}

export function hasBrand(value: string | null | undefined): boolean {
  return realBrand(value) !== "";
}
