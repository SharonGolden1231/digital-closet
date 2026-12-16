import { supabase } from "./supabase";
import { authFetch } from "./authFetch";
import type { ClosetItem, LookupSuggestion, WebPicture } from "../types";
import { realBrand } from "./brand";

// Extra information a channel passes along when it adds an item.
export type AddMeta = {
  file?: File; // the user's own garment photo (camera channel)
  raw?: unknown; // the model's raw answer, kept for audit and re-checks
};

const BUCKET = "closet-private";

// One outfit option from the stylist: real item ids from the closet, plus any
// pieces the user does not own yet.
export type Outfit = {
  title: string;
  note: string;
  itemIds: string[];
  missing: string[];
};
const PHOTO_MAX_SIDE = 1600;
const PHOTO_QUALITY = 0.85;
const THUMB_MAX_SIDE = 400;
const THUMB_QUALITY = 0.7;

// A client-side id so a retried save can never create a duplicate item.
export function newItemId(): string {
  const c: any = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Shrinks a photo and re-encodes it as JPEG. Browsers apply the photo's
// rotation when decoding, so the result is upright.
function resizeToJpeg(
  file: File,
  maxSide: number,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Couldn't prepare the photo."));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Couldn't prepare the photo.")),
        "image/jpeg",
        quality
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Couldn't read the photo."));
    };
    img.src = url;
  });
}

async function uploadJpeg(path: string, blob: Blob): Promise<void> {
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (!error) return;
  // A retry of an earlier upload finds the file already there; that is fine.
  const status = String((error as any).statusCode ?? "");
  if (status === "409" || /already exists|duplicate/i.test(error.message)) {
    return;
  }
  throw new Error("Photo upload failed: " + error.message);
}

function channelOf(item: ClosetItem): "camera" | "tag" | "manual" {
  const signals = item.source_signals || [];
  if (signals.includes("image")) return "camera";
  if (signals.includes("tag_scan")) return "tag";
  return "manual";
}

const FIT_KEYS = ["fit_height_cm", "fit_chest_cm", "fit_waist_cm", "fit_hip_cm"] as const;

// The size/fit part of a new item's request; nothing when the item has none.
function sizePayload(item: ClosetItem): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (item.size || (item.size_equivalents && item.size_equivalents.length) || item.body_code_raw) {
    out.size = {
      printed: item.size ?? null,
      system: item.size_system ?? null,
      equivalents: item.size_equivalents ?? null,
      evidence: item.size_evidence ?? null,
      body_code_raw: item.body_code_raw ?? null,
      source: item.size_source ?? "user",
    };
  }
  if (FIT_KEYS.some((k) => item[k] != null)) {
    out.fit = {
      height_cm: item.fit_height_cm ?? null,
      chest_cm: item.fit_chest_cm ?? null,
      waist_cm: item.fit_waist_cm ?? null,
      hip_cm: item.fit_hip_cm ?? null,
      source: item.fit_source ?? "user",
    };
  }
  return out;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Size/fit fields of one row from the server (GET or PATCH answer).
function sizeFieldsOf(r: any): Partial<ClosetItem> {
  return {
    size: r.size ?? null,
    size_system: r.size_system ?? null,
    size_equivalents: Array.isArray(r.size_equivalents) ? r.size_equivalents : null,
    size_evidence: r.size_evidence ?? null,
    size_source: r.size_source ?? null,
    body_code_raw: r.body_code_raw ?? null,
    fit_height_cm: numOrNull(r.fit_height_cm),
    fit_chest_cm: numOrNull(r.fit_chest_cm),
    fit_waist_cm: numOrNull(r.fit_waist_cm),
    fit_hip_cm: numOrNull(r.fit_hip_cm),
    fit_source: r.fit_source ?? null,
  };
}

// Saves one confirmed item: photo and thumbnail go to the user's private
// folder first, then the item row. Throws on failure so the caller can offer
// a retry. Safe to call again for the same item.
export async function saveItem(item: ClosetItem, meta: AddMeta): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) throw new Error("Please sign in again.");

  const images: { type: "photo" | "thumb"; path: string }[] = [];
  if (meta.file) {
    const photoPath = `${userId}/${item.id}/original.jpg`;
    const thumbPath = `${userId}/${item.id}/thumb.jpg`;
    let photo: Blob | null = null;
    let thumb: Blob | null = null;
    try {
      [photo, thumb] = await Promise.all([
        resizeToJpeg(meta.file, PHOTO_MAX_SIDE, PHOTO_QUALITY),
        resizeToJpeg(meta.file, THUMB_MAX_SIDE, THUMB_QUALITY),
      ]);
    } catch {
      // The browser could not decode this photo (for example some phone
      // formats). Save the item without a photo rather than lose it; it shows
      // an emoji and stays marked incomplete until a photo is added.
    }
    if (photo && thumb) {
      await uploadJpeg(photoPath, photo);
      await uploadJpeg(thumbPath, thumb);
      images.push({ type: "photo", path: photoPath });
      images.push({ type: "thumb", path: thumbPath });
    }
  }

  const res = await authFetch("/api/items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: item.id,
      name: item.name,
      category: item.category,
      sub_category: item.sub_category,
      sub_category_confidence: item.sub_category_confidence,
      colors: item.colors,
      pattern: item.pattern,
      garment_fit: item.fit ?? null,
      brand: item.brand,
      material: item.material,
      channel: channelOf(item),
      category_source: item.category_source ?? null,
      // Label codes and brand source (Tag Scan only; the server ignores them
      // for other channels). An item with a code is looked up after saving.
      style_code: item.style_code ?? null,
      color_code: item.color_code ?? null,
      barcode: item.barcode ?? null,
      brand_source: item.brand_source ?? null,
      images,
      raw: meta.raw ?? null,
      ...sizePayload(item),
    }),
  });
  if (!res.ok) {
    let message = "Couldn't save item.";
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
}

function badgeOf(channel: string, brand: string | null): string {
  if (channel === "camera") return "Camera Upload";
  if (channel === "tag") return "Digitized via Tag";
  if (channel === "brand_import") return `Imported from ${realBrand(brand) || "brand"}`;
  return "Manually Cataloged";
}

function signalsOf(channel: string): string[] {
  if (channel === "camera") return ["image"];
  if (channel === "tag") return ["tag_scan"];
  return ["manual"];
}

// Loads the signed-in user's closet. Thumbnails feed the grid; full photos
// are returned separately for the detail view.
export async function loadCloset(): Promise<{ items: ClosetItem[] }> {
  const res = await authFetch("/api/items", { method: "GET" });
  if (!res.ok) throw new Error("Couldn't load your closet.");
  const body = await res.json();
  const items = ((body.items ?? []) as any[]).map((r) => {
    return {
      id: r.id,
      name: r.name ?? "Item",
      category: r.category ?? "Top",
      sub_category: r.subcategory ?? "",
      sub_category_confidence: r.subcategory_confidence ?? "high",
      colors:
        Array.isArray(r.color_names) && r.color_names.length
          ? r.color_names
          : ["Black"],
      pattern: r.pattern ?? "Solid",
      fit: r.fit ?? null,
      brand: r.brand ?? "Unknown",
      material: r.material ?? "",
      source_signals: signalsOf(r.ingestion_channel),
      badge: badgeOf(r.ingestion_channel, r.brand),
      // An accepted web picture (sent only while web pictures are on) is
      // shown instead of the item's own photo; the own photo is kept.
      imageUrl: (r.display_image_source === "web_catalog" && r.webPicture?.image_url) || r.thumbUrl || undefined,
      ownImageUrl: r.thumbUrl ?? undefined,
      addedAt: r.created_at,
      style_code: r.style_code ?? null,
      color_code: r.color_code ?? null,
      barcode: r.barcode ?? null,
      review_status: r.review_status ?? null,
      webPicture: r.display_image_source === "web_catalog" && r.webPicture ? (r.webPicture as WebPicture) : null,
      suggestions: Array.isArray(r.suggestions) ? (r.suggestions as LookupSuggestion[]) : [],
      ...sizeFieldsOf(r),
    } as ClosetItem;
  });
  return { items };
}

// The full-size photo for one item, fetched when the item is opened.
export async function getPhotoUrl(id: string): Promise<string | null> {
  const res = await authFetch(`/api/items?photo=${encodeURIComponent(id)}`, {
    method: "GET",
  });
  if (!res.ok) return null;
  const body = await res.json();
  return typeof body.url === "string" ? body.url : null;
}

// Changes a saved item's category and type. Returns the values the server
// stored. Throws with the server's message on failure.
export async function reclassifyItem(
  id: string,
  category: string,
  subCategory: string
): Promise<{ category: string; sub_category: string }> {
  const res = await authFetch("/api/items", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, category, sub_category: subCategory }),
  });
  if (!res.ok) {
    let message = "Couldn't change the type. Please try again.";
    if (res.status === 404) message = "This item no longer exists. Please refresh the page.";
    throw new Error(message);
  }
  const body = await res.json();
  const row = body?.item ?? {};
  return {
    category: row.category ?? category,
    sub_category: row.subcategory ?? subCategory,
  };
}

// Saves the person's correction of a saved item's size and fit (in cm).
// Returns the size/fit fields the server stored. Throws on failure.
export async function updateItemSize(
  id: string,
  size: { printed: string | null; system: string | null },
  fit: { height_cm: number | null; chest_cm: number | null; waist_cm: number | null; hip_cm: number | null }
): Promise<Partial<ClosetItem>> {
  const res = await authFetch("/api/items", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, size, fit }),
  });
  if (!res.ok) {
    let message = "Couldn't save the size. Please try again.";
    if (res.status === 404) message = "This item no longer exists. Please refresh the page.";
    else {
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        /* keep the generic message */
      }
    }
    throw new Error(message);
  }
  const body = await res.json();
  return sizeFieldsOf(body?.item ?? {});
}

// Saves the person's garment fit (Slim, Regular, ...) for a saved item; ""
// clears it. Returns the stored fit (null = none).
export async function updateItemFit(id: string, fit: string): Promise<string | null> {
  const res = await authFetch("/api/items", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, garment_fit: fit || null }),
  });
  if (!res.ok) {
    let message = "Couldn't save the fit. Please try again.";
    if (res.status === 404) message = "This item no longer exists. Please refresh the page.";
    else {
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        /* keep the generic message */
      }
    }
    throw new Error(message);
  }
  const body = await res.json();
  return typeof body?.item?.fit === "string" ? body.item.fit : null;
}

// Saves the person's brand for a saved item (server sets brand_source 'user';
// empty is stored as "Unknown"). Never starts a lookup. Returns the stored brand.
export async function updateItemBrand(id: string, brand: string): Promise<string> {
  const res = await authFetch("/api/items", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, brand }),
  });
  if (!res.ok) {
    let message = "Couldn't save the brand. Please try again.";
    if (res.status === 404) message = "This item no longer exists. Please refresh the page.";
    else {
      try {
        const body = await res.json();
        if (body?.error) message = body.error;
      } catch {
        /* keep the generic message */
      }
    }
    throw new Error(message);
  }
  const body = await res.json();
  return typeof body?.item?.brand === "string" ? body.item.brand : brand || "Unknown";
}

// Runs the reference lookup for one saved item, only when the person taps
// "Find this item". Returns a short status for the item panel.
export async function findThisItem(
  id: string
): Promise<{ state: "found" | "none" | "searching"; changes: Record<string, unknown>; brandSuggestion: string }> {
  const res = await authFetch("/api/lookup-item", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ item_id: id }),
  });
  if (res.status === 202) return { state: "searching", changes: {}, brandSuggestion: "" };
  if (!res.ok) {
    let message = "Couldn't search for this item. Please try again.";
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  const body = await res.json();
  const found = Array.isArray(body?.candidates) && body.candidates.length > 0;
  return {
    state: found ? "found" : "none",
    changes: body?.changes && typeof body.changes === "object" ? body.changes : {},
    // A brand found on a matched page for an item whose brand the person set:
    // never saved by the server, offered as "Found: X. Use it?".
    brandSuggestion: realBrand(typeof body?.brand_suggestion === "string" ? body.brand_suggestion : ""),
  };
}

// Accepts a picture suggestion as the item's picture. The database function
// checks that the item is this user's and that web pictures are on.
export async function acceptPictureSuggestion(suggestionId: string): Promise<void> {
  const { error } = await supabase.rpc("accept_picture_suggestion", { p_suggestion_id: suggestionId });
  if (error) throw new Error(suggestionError(error.message, "Couldn't use this picture. Please try again."));
}

// Removes a suggestion (a picture, also the item's current picture, or a brand).
export async function removeSuggestion(suggestionId: string): Promise<void> {
  const { error } = await supabase.rpc("remove_suggestion", { p_suggestion_id: suggestionId });
  if (error) throw new Error(suggestionError(error.message, "Couldn't remove this suggestion. Please try again."));
}

function suggestionError(message: string, fallback: string): string {
  if (/web_pictures_off/.test(message)) return "Web pictures are turned off.";
  if (/suggestion_not_found/.test(message)) return "This suggestion no longer exists. Please refresh the page.";
  return fallback;
}

// Soft-removes an item (kept for a purge job, hidden from the closet).
export async function deleteItem(id: string): Promise<void> {
  const res = await authFetch(`/api/items?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  // 404 means it is already gone (for example removed in another tab).
  if (!res.ok && res.status !== 404) throw new Error("Couldn't remove item.");
}
