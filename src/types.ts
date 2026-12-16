export interface ClosetItem {
  id: string;
  name: string;
  category: string;
  sub_category: string;
  sub_category_confidence: "high" | "low";
  colors: string[];
  pattern: string;
  fit: string | null;
  brand: string;
  material: string;
  source_signals: string[];
  badge: string;
  imageUrl?: string;
  // The item's own photo (thumbnail), kept apart from an accepted web picture.
  ownImageUrl?: string;
  addedAt: string;
  // Size as printed on the label (or entered by the person) and the body the
  // garment is made for, in cm. Sources: "label" (tag scan) or "user".
  size?: string | null;
  size_system?: string | null;
  size_equivalents?: { system: string; value: string }[] | null;
  size_evidence?: string | null;
  size_source?: "label" | "user" | null;
  body_code_raw?: string | null;
  fit_height_cm?: number | null;
  fit_chest_cm?: number | null;
  fit_waist_cm?: number | null;
  fit_hip_cm?: number | null;
  fit_source?: "label" | "brand_chart" | "user" | null;
  // Label codes saved with the item; "Find this item" needs one of them.
  style_code?: string | null;
  color_code?: string | null;
  barcode?: string | null;
  // Where the brand came from on first save ("label" = read from the tag).
  brand_source?: "label" | "user" | null;
  // Lookup state (server): "searching", "deferred" (over today's lookup
  // limit, retried tomorrow), "ready", "no_picture", ...
  review_status?: string | null;
  // Accepted web picture (only when web pictures are on for this user).
  webPicture?: WebPicture | null;
  // Pending suggestions from the lookup (pictures only when web pictures are on).
  suggestions?: LookupSuggestion[];
  // Where the category came from, sent when the item is first saved
  // ("user" = picked or confirmed by the person). Not read back yet.
  category_source?: "label" | "user" | "guess" | null;
}

// A picture the lookup found, shown by link to the source (never stored).
export interface WebPicture {
  suggestion_id: string;
  image_url: string;
  source_url: string;
  site: string;
  // "other_colour" is labelled as such; "similar" is never offered.
  level: "exact" | "other_colour" | "same_model";
}

export type LookupSuggestion =
  | ({ id: string; kind: "picture" } & Omit<WebPicture, "suggestion_id">)
  | { id: string; kind: "brand"; value: string };

export interface AdminLog {
  id: string;
  ts: string;
  method: string;
  exception: string;
  detail: string;
}

export interface ClassifyResponse {
  phase: string;
  status: "success" | "fail";
  message: string;
  name?: string;
  category?: string;
  sub_category?: string;
  sub_category_confidence?: "high" | "low";
  colors?: string[];
  pattern?: string;
  fit?: string | null;
  brand?: string;
  material?: string;
}

export interface TagScanResponse {
  status: "success" | "partial" | "unreadable" | "not_a_tag" | "care_only";
  message: string;
  // false when the label has no style code, barcode or brand (status "care_only").
  identified?: boolean;
  extracted: {
    brand: string;
    reference: string;
    rn_number: string;
    // Canadian CA number as printed ("" if none).
    ca_number?: string;
    barcode: string;
    country: string;
    composition: string;
    size_raw: string;
    size_decoded: string;
    // Main size exactly as printed, its system, other printed sizes, the label text it came from.
    size_printed?: string;
    size_system?: string;
    size_equivalents?: { system?: string; value?: string }[];
    size_evidence?: string;
    // Set by the server when the printed brand was a company name
    // ("PULL & BEAR ESPAÑA S.A." → brand "Pull&Bear").
    brand_as_printed?: string;
    // The label names the Inditex group ("ITX"), not a brand.
    brand_group_inditex?: boolean;
    // Body measurements from a body code like 165/84A (the code stays in size_raw).
    body_fit?: { height_cm?: number; chest_cm?: number; waist_cm?: number };
  };
  decoded: {
    color_from_ref: string;
    color_code: string;
    size_international: string;
    brand_group: string;
  };
  classification: {
    name: string;
    category: string;
    sub_category: string;
    sub_category_confidence: "high" | "low";
    // "label" only when the tag's printed text names the garment type.
    category_source?: "label" | "guess";
    colors: string[];
    pattern: string;
    fit: string;
    material: string;
  };
  search: {
    query: string;
    suggested_sites: string[];
  };
  discontinued_likely: boolean;
  source_signals: string[];
}

export type Tab = "closet" | "add" | "stylist" | "logs" | "requests" | "settings";
export type Channel = "A" | "B" | "C" | "D";
