import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import {
  Camera,
  Tag,
  ShoppingBag,
  PenLine,
  Grid3X3,
  Plus,
  MessageCircle,
  Terminal,
  CheckCircle,
  AlertTriangle,
  RotateCcw,
  Shirt,
  Layers,
  Send,
  X,
  ExternalLink,
  Upload,
  Scan,
  LogOut,
  Settings as SettingsIcon,
  Users,
} from "lucide-react";
import type {
  ClosetItem,
  AdminLog,
  ClassifyResponse,
  TagScanResponse,
  Tab,
  Channel,
} from "./types";
import { supabase, authConfigured, OPENED_FROM_RECOVERY_LINK } from "./lib/supabase";
import { authFetch } from "./lib/authFetch";
import { saveItem, loadCloset, newItemId, getPhotoUrl, deleteItem, reclassifyItem, updateItemSize, updateItemBrand, updateItemFit, findThisItem, acceptPictureSuggestion, removeSuggestion } from "./lib/closetSync";
import { realBrand, hasBrand } from "./lib/brand";
import { ItemBrandField } from "./components/closet/ItemBrandField";
import { ItemPictureSuggestions } from "./components/closet/ItemPictureSuggestions";
import type { AddMeta, Outfit } from "./lib/closetSync";
import { BUCKETS, bucketOf, bucketLabel, emojiFor } from "./lib/taxonomy";
import { ACCOUNT_DELETING_EVENT } from "./lib/authFetch";
import { getAccount, getProfile } from "./lib/account";
import type { AccountStatus, ProfileResponse } from "./lib/account";
import { identify, track, resetTracking } from "./lib/track";
import { InviteSignUp } from "./screens/InviteSignUp";
import { ConsentScreen } from "./screens/ConsentScreen";
import { Onboarding } from "./screens/Onboarding";
import type { Step as OnboardingStep } from "./screens/Onboarding";
import { Settings } from "./screens/Settings";
import { DeletionPending } from "./screens/DeletionPending";
import { Page, Title, Primary, Secondary } from "./screens/ui";
import { ForgotPassword, SetNewPassword, signInErrorMessage } from "./screens/PasswordScreens";
import { InviteCard } from "./screens/InviteCard";
import { RequestAccess } from "./screens/RequestAccess";
import { AccessRequests } from "./screens/AccessRequests";
import type { Bucket } from "./lib/taxonomy";
import { COLOR_HEX } from "./lib/itemStyle";
import { ItemTile } from "./components/closet/ItemTile";
import { ClosetFolders } from "./components/closet/ClosetFolders";
import { ClosetViewToggle } from "./components/closet/ClosetViewToggle";
import type { ClosetView } from "./components/closet/ClosetViewToggle";
import { ChangeTypeSheet } from "./components/closet/ChangeTypeSheet";
import { bucketFor } from "./lib/closetBuckets";
import { describeSize, sizeFieldsFromTag, SIZE_SYSTEMS } from "./lib/sizeLabel";
import type { FitCm } from "./lib/sizeLabel";
import { ItemSizeSection, SizeInputs } from "./components/closet/ItemSizeSection";
import { categorySourceFor } from "./lib/categorySource";
import type { SizeUnits } from "./lib/sizeLabel";

const SIZE_UNITS_KEY = "dc.sizeUnits";

// Per-device choice of cm or inches for tag sizes; falls back to the units the
// person chose for their measurements, else inches (as onboarding starts).
function readSizeUnits(fallback: SizeUnits): SizeUnits {
  try {
    const v = window.localStorage.getItem(SIZE_UNITS_KEY);
    if (v === "metric" || v === "imperial") return v;
  } catch {
    // Storage blocked: use the fallback.
  }
  return fallback;
}

function saveSizeUnits(units: SizeUnits) {
  try {
    window.localStorage.setItem(SIZE_UNITS_KEY, units);
  } catch {
    // Storage blocked: the choice lasts for this screen only.
  }
}

// ─── Constants ────────────────────────────────────────────────────────────────

const CATEGORY_ICONS: Record<string, string> = {
  Top: "👕",
  Bottom: "👖",
  Outerwear: "🧥",
  Dress: "👗",
  Jumpsuit: "🦱",
  Footwear: "👟",
  Accessory: "👜",
  Activewear: "🏃",
  Swimwear: "🩱",
  Sleepwear: "🌙",
};

const MANUAL_CATEGORIES = [
  {
    category: "Top",
    subCategories: [
      "T-Shirt",
      "Tank Top",
      "Button-Down",
      "Blouse",
      "Polo",
      "Hoodie",
      "Sweatshirt",
      "Sweater",
      "Cardigan",
      "Knit Vest",
      "Crop Top",
    ],
  },
  {
    category: "Bottom",
    subCategories: [
      "Jeans",
      "Chinos",
      "Tailored Trousers",
      "Shorts",
      "Skirt",
      "Leggings",
      "Joggers",
    ],
  },
  {
    category: "Outerwear",
    subCategories: [
      "Bomber",
      "Trench Coat",
      "Puffer",
      "Blazer",
      "Denim Jacket",
      "Leather Jacket",
    ],
  },
  {
    category: "Dress",
    subCategories: [
      "Mini Dress",
      "Midi Dress",
      "Maxi Dress",
      "Wrap Dress",
      "Slip Dress",
    ],
  },
  {
    category: "Jumpsuit",
    subCategories: ["Jumpsuit", "Playsuit", "Romper"],
  },
  {
    category: "Footwear",
    subCategories: ["Sneakers", "Boots", "Loafers", "Heels", "Sandals", "Slides"],
  },
  {
    category: "Accessory",
    subCategories: ["Belt", "Bag", "Hat", "Scarf", "Sunglasses", "Watch", "Jewelry"],
  },
  {
    category: "Activewear",
    subCategories: [
      "Sports Bra",
      "Leggings",
      "Track Pants",
      "Athletic Top",
      "Gym Shorts",
    ],
  },
  {
    category: "Swimwear",
    subCategories: ["Bikini Top", "Bikini Bottom", "One-Piece", "Swim Shorts"],
  },
  {
    category: "Sleepwear",
    subCategories: ["Pyjama Top", "Pyjama Bottom", "Nightgown", "Robe"],
  },
];

// Returns the canonical taxonomy spelling for a category (case-insensitive),
// or null when it is blank or outside the taxonomy.
function canonicalCategory(raw: string | null | undefined): string | null {
  const key = (raw || "").trim().toLowerCase();
  if (!key) return null;
  const match = MANUAL_CATEGORIES.find((c) => c.category.toLowerCase() === key);
  return match ? match.category : null;
}

// Returns the taxonomy spelling of a type when it belongs to the category,
// otherwise null (so the user picks one).
function matchSubCategory(category: string, raw: string | null | undefined): string | null {
  const key = (raw || "").trim().toLowerCase();
  const cat = MANUAL_CATEGORIES.find((c) => c.category === category);
  if (!key || !cat) return null;
  return cat.subCategories.find((s) => s.toLowerCase() === key) || null;
}

// Shown when a scan returns no usable category: the user must pick a category
// and then a type before "Add to Closet" is enabled.
function CategoryPicker({
  value,
  onChange,
  subValue,
  onSubChange,
}: {
  value: string | null;
  onChange: (category: string) => void;
  subValue: string | null;
  onSubChange: (subCategory: string) => void;
}) {
  const subOptions = (MANUAL_CATEGORIES.find((c) => c.category === value) || { subCategories: [] as string[] })
    .subCategories;
  return (
    <div className="space-y-2">
      <p className="text-xs uppercase tracking-widest font-medium" style={{ color: "var(--mid-grey)" }}>
        Pick a category to continue
      </p>
      <div className="grid grid-cols-2 gap-2">
        {MANUAL_CATEGORIES.map((cat) => {
          const selected = value === cat.category;
          return (
            <button
              key={cat.category}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(cat.category)}
              className="flex items-center gap-3 p-3 rounded-xl text-left transition-all"
              style={{
                background: selected ? "var(--success-bg)" : "white",
                border: "1px solid " + (selected ? "var(--emerald)" : "var(--warm-grey)"),
              }}
            >
              <span className="text-2xl">{CATEGORY_ICONS[cat.category] || "👗"}</span>
              <span className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                {cat.category}
              </span>
            </button>
          );
        })}
      </div>
      {value && subOptions.length > 0 && (
        <>
          <p className="text-xs uppercase tracking-widest font-medium pt-2" style={{ color: "var(--mid-grey)" }}>
            Pick a type
          </p>
          <div className="flex flex-wrap gap-2">
            {subOptions.map((sub) => {
              const selected = subValue === sub;
              return (
                <button
                  key={sub}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSubChange(sub)}
                  className="px-3 py-2 rounded-full text-xs font-medium transition-all"
                  style={{
                    background: selected ? "var(--success-bg)" : "white",
                    border: "1px solid " + (selected ? "var(--emerald)" : "var(--warm-grey)"),
                    color: "var(--ink)",
                  }}
                >
                  {sub}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

// Category and type on a scan's confirm screen. The AI's answer is used until
// the user changes it; a missing AI category forces a pick (category + type).
function useCategoryChoice(aiCategoryRaw: string | null | undefined, aiSubRaw: string | null | undefined) {
  const [pickedCategory, setPickedCategory] = useState<string | null>(null);
  const [pickedSub, setPickedSub] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const aiCategory = canonicalCategory(aiCategoryRaw);
  const aiSub = (aiSubRaw || "").trim();
  const overridden = pickedCategory !== null;
  const category = overridden ? pickedCategory : aiCategory;
  const subCategory = overridden ? pickedSub || "" : aiSub;
  // What the picker shows as selected: the user's pick, else the AI's answer.
  const shownCategory = category;
  const shownSub = overridden ? pickedSub : aiCategory ? matchSubCategory(aiCategory, aiSub) : null;
  return {
    aiCategory,
    aiSub,
    category,
    subCategory,
    overridden,
    pickerOpen: !aiCategory || changing,
    ready: !!category && (!overridden || !!pickedSub),
    // Only a change against a category the AI did return counts as a change.
    changedFromAi: !!aiCategory && overridden && (pickedCategory !== aiCategory || (pickedSub || "") !== aiSub),
    shownCategory,
    shownSub,
    openPicker: () => setChanging(true),
    pickCategory: (cat: string) => {
      setPickedCategory(cat);
      setPickedSub(matchSubCategory(cat, aiSub));
    },
    pickSub: (sub: string) => {
      setPickedCategory(shownCategory);
      setPickedSub(sub);
    },
    reset: () => {
      setPickedCategory(null);
      setPickedSub(null);
      setChanging(false);
    },
  };
}

type CategoryChoice = ReturnType<typeof useCategoryChoice>;

// Name for an item whose type the user changed before saving, so the AI's
// old garment word ("Trousers") is not kept: "Zara Camel Trench Coat".
function nameFromType(brand: string | null | undefined, colors: string[] | null | undefined, type: string): string {
  const b = (brand || "").split(" (")[0].trim();
  const parts = [b && b.toLowerCase() !== "unknown" ? b : "", colors && colors[0] ? colors[0] : "", type];
  return parts.filter(Boolean).join(" ");
}

// Confirm-screen control: a "Change" link (or the open picker), plus the
// low-confidence note for Tag Scan categories not printed on the label.
function ConfirmCategory({ choice, lowConfidence }: { choice: CategoryChoice; lowConfidence: boolean }) {
  return (
    <div className="space-y-2">
      {(lowConfidence || !choice.pickerOpen) && (
        <div className="flex items-center gap-3">
          {lowConfidence && (
            <p className="text-xs" style={{ color: "#92400E" }}>
              Low confidence: please confirm the category
            </p>
          )}
          {!choice.pickerOpen && (
            <button
              type="button"
              onClick={choice.openPicker}
              className="ml-auto text-xs font-medium underline"
              style={{ color: "var(--emerald)" }}
            >
              Change category
            </button>
          )}
        </div>
      )}
      {choice.pickerOpen && (
        <CategoryPicker
          value={choice.shownCategory}
          onChange={choice.pickCategory}
          subValue={choice.shownSub}
          onSubChange={choice.pickSub}
        />
      )}
    </div>
  );
}

const COLORS_LIST = [
  "Black", "White", "Navy", "Grey", "Beige", "Brown", "Red", "Pink",
  "Orange", "Yellow", "Green", "Blue", "Purple", "Cream", "Olive",
  "Burgundy", "Camel", "Tan",
];

const PATTERNS = [
  "Solid", "Striped", "Plaid", "Check", "Floral", "Graphic", "Abstract",
  "Animal Print", "Camo", "Tie-Dye", "Houndstooth", "Polka Dot", "Color Block",
];

const FITS = ["Slim", "Regular", "Relaxed", "Oversized", "Cropped", "Tailored"];

// The garment fit control (Manual add and Tag Scan "Save without brand").
function FitSelect({
  value,
  onChange,
  compact = false,
  disabled = false,
}: {
  value: string;
  onChange: (v: string) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  // A saved fit outside the list (an older AI word) stays selectable.
  const extra = value && !FITS.includes(value) ? value : "";
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={compact ? "mt-1 w-full rounded-lg px-2 py-1.5 text-sm" : "w-full px-3 py-2 rounded-xl text-sm focus:outline-none"}
      style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--ink)", opacity: disabled ? 0.6 : 1 }}
    >
      <option value="">—</option>
      {extra && <option value={extra}>{extra}</option>}
      {FITS.map((f) => (
        <option key={f}>{f}</option>
      ))}
    </select>
  );
}

// Item card: garment fit, editable once the item is saved. Saved on change.
function ItemFitField({ item, canEdit, onSave }: { item: ClosetItem; canEdit: boolean; onSave: (fit: string) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setError(""), [item.id]);
  const change = async (v: string) => {
    if (v === (item.fit || "")) return;
    setSaving(true);
    setError("");
    try {
      await onSave(v);
    } catch (e: any) {
      setError(e?.message || "Couldn't save the fit. Please try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="pb-2" style={{ borderBottom: "1px solid var(--warm-grey)" }}>
      <div className="flex justify-between items-center gap-3">
        <span className="text-xs uppercase tracking-wider font-medium" style={{ color: "var(--mid-grey)" }}>
          Fit
        </span>
        {canEdit ? (
          <div className="w-36">
            <FitSelect value={item.fit || ""} onChange={change} compact disabled={saving} />
          </div>
        ) : (
          <span className="text-xs" style={{ color: "var(--ink)" }}>
            {item.fit || "—"}
          </span>
        )}
      </div>
      {error && (
        <p className="text-xs mt-1" style={{ color: "#B91C1C" }}>
          {error}
        </p>
      )}
    </div>
  );
}

// A fit word from the AI, if it is one of the fit options ("" otherwise).
function fitOption(v: string | null | undefined): string {
  const t = (v || "").trim().toLowerCase();
  return FITS.find((f) => f.toLowerCase() === t) || "";
}

const BRANDS = [
  { name: "Zara", abbr: "ZR", bg: "#1a1a1a", url: "https://www.zara.com" },
  { name: "H&M", abbr: "H&M", bg: "#e50010", url: "https://www.hm.com" },
  { name: "Nike", abbr: "NK", bg: "#111111", url: "https://www.nike.com" },
  { name: "Mango", abbr: "MNG", bg: "#4a3728", url: "https://www.mango.com" },
  { name: "Uniqlo", abbr: "UQ", bg: "#cc0000", url: "https://www.uniqlo.com" },
  { name: "ASOS", abbr: "ASOS", bg: "#2d2d2d", url: "https://www.asos.com" },
  { name: "Adidas", abbr: "ADI", bg: "#000000", url: "https://www.adidas.com" },
  { name: "Massimo Dutti", abbr: "MD", bg: "#5c4a3a", url: "https://www.massimodutti.com" },
];

// ─── Utility ──────────────────────────────────────────────────────────────────

function genLogId() {
  return "l_" + Date.now();
}

// Vercel enforces a hard, non-configurable 4.5MB request body limit at the
// infrastructure level (confirmed via direct 413 responses; cannot be raised
// via vercel.json or code). Base64 inflates raw bytes by ~33%, so anything
// over ~3.3MB raw blows the cap once encoded — routine for full-resolution
// iPhone photos, especially close-up tag shots. OCR/classification doesn't
// need full sensor resolution, so downscale before sending.
const MAX_DIMENSION = 2000; // px, longest side
const JPEG_QUALITY = 0.85;
const MAX_RAW_BYTES = 3.3 * 1024 * 1024; // leaves headroom under the 4.5MB encoded cap

function compressImage(file: File): Promise<{ base64: string; mediaType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);

      let { width, height } = img;
      if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
        const scale = MAX_DIMENSION / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Canvas context unavailable"));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);

      const tryEncode = (quality: number) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error("Image encoding failed"));
              return;
            }
            if (blob.size > MAX_RAW_BYTES && quality > 0.5) {
              tryEncode(quality - 0.1);
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const result = reader.result as string;
              resolve({ base64: result.split(",")[1], mediaType: "image/jpeg" });
            };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          },
          "image/jpeg",
          quality
        );
      };
      tryEncode(JPEG_QUALITY);
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Image failed to load for compression"));
    };

    img.src = objectUrl;
  });
}

function buildShopSearchUrl(query: string) {
  return "https://www.google.com/search?q=" + encodeURIComponent(query) + "&tbm=shop";
}

// ─── Login ────────────────────────────────────────────────────────────────────

function LoginScreen() {
  const [mode, setMode] = useState<"signin" | "invite" | "forgot" | "request" | "request_full">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (busy || !email.trim() || !password) return;
    if (!authConfigured) {
      setError("Sign-in isn't set up on this site yet.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: password,
      });
      if (signInError) {
        setError(signInErrorMessage(signInError));
      }
    } catch {
      setError("Couldn't sign in — check your connection and try again.");
    }
    setBusy(false);
  };

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center px-6"
      style={{ background: "#1A3028" }}
    >
      <div className="w-full max-w-xs space-y-10 fade-up">
        <div className="space-y-4 text-center">
          <div
            className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center float-anim"
            style={{
              background: "rgba(61,122,95,0.3)",
              border: "1px solid rgba(61,122,95,0.5)",
            }}
          >
            <Shirt size={28} color="#B8956A" />
          </div>
          <div>
            <h1 className="serif text-4xl" style={{ color: "#F7F4EE", lineHeight: 1.1 }}>
              Digital
              <br />
              <em>Closet</em>
            </h1>
            <p className="text-sm mt-2" style={{ color: "rgba(181,175,164,0.8)" }}>
              AI-powered wardrobe intelligence
            </p>
          </div>
        </div>
        {mode === "invite" ? (
          <InviteSignUp onBack={() => setMode("signin")} onWaveFull={() => setMode("request_full")} />
        ) : mode === "request" || mode === "request_full" ? (
          <RequestAccess onBack={() => setMode("signin")} waveFull={mode === "request_full"} />
        ) : mode === "forgot" ? (
          <ForgotPassword
            initialEmail={email}
            onBack={() => {
              setMode("signin");
              setError("");
            }}
          />
        ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label
            className="text-xs uppercase tracking-widest font-medium block"
            style={{ color: "#B8956A" }}
          >
            Email
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="username"
            autoFocus
            className="w-full px-4 py-3 rounded-xl text-sm focus:outline-none"
            style={{
              background: "rgba(255,255,255,0.07)",
              border: "1px solid rgba(61,122,95,0.4)",
              color: "#F7F4EE",
            }}
          />
          <label
            className="text-xs uppercase tracking-widest font-medium block"
            style={{ color: "#B8956A" }}
          >
            Password
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Your password"
            autoComplete="current-password"
            className="w-full px-4 py-3 rounded-xl text-sm focus:outline-none"
            style={{
              background: "rgba(255,255,255,0.07)",
              border: "1px solid rgba(61,122,95,0.4)",
              color: "#F7F4EE",
            }}
          />
          {error && (
            <p className="text-xs" style={{ color: "#F5B5B5" }}>
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !email.trim() || !password}
            className="w-full py-3 rounded-xl text-sm font-medium transition-all disabled:opacity-40"
            style={{ background: "#B8956A", color: "#1A3028" }}
          >
            {busy ? "Signing in…" : "Sign in →"}
          </button>
          <p className="text-xs text-center">
            <button
              type="button"
              onClick={() => setMode("forgot")}
              className="underline"
              style={{ color: "rgba(181,175,164,0.8)" }}
            >
              Forgot password?
            </button>
          </p>
          <p className="text-xs text-center pt-1" style={{ color: "rgba(181,175,164,0.7)" }}>
            Invite-only.{" "}
            <button type="button" onClick={() => setMode("invite")} className="underline">
              I have an invite code
            </button>
          </p>
          <p className="text-xs text-center" style={{ color: "rgba(181,175,164,0.7)" }}>
            No code?{" "}
            <button type="button" onClick={() => setMode("request")} className="underline">
              Request access
            </button>
          </p>
        </form>
        )}
      </div>
    </div>
  );
}

// ─── Channel A: Camera Upload ─────────────────────────────────────────────────

function ChannelA({
  onAddItem,
  onLog,
}: {
  onAddItem: (
    item: Partial<ClosetItem>,
    imageUrl?: string,
    meta?: AddMeta
  ) => void;
  onLog: (method: string, exc: string, detail: string) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "loading" | "fail" | "success" | "done">("idle");
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<ClassifyResponse | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const choice = useCategoryChoice(result ? result.category : null, result ? result.sub_category : null);
  const { category, subCategory, ready } = choice;

  const handleFile = useCallback(
    async (file: File) => {
      if (file.type.indexOf("image/") !== 0) {
        setMessage("Please upload an image file.");
        setPhase("fail");
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      setPreview(objectUrl);
      setPhotoFile(file);
      choice.reset();
      setPhase("loading");
      setMessage("Evaluating image quality…");

      try {
        // Shrink the photo first (same step the tag scan uses) so a large
        // phone photo cannot exceed the server's request size limit.
        const { base64, mediaType } = await compressImage(file);
        const res = await authFetch("/api/classify-item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: base64,
            mediaType,
          }),
        });

        const data: any = await res.json();

        if (!res.ok) {
          setResult(null);
          setMessage(data.detail || data.message || data.error || "Classification failed — try again.");
          setPhase("fail");
          onLog("camera_upload", "API_ERROR", data.detail || data.error || `HTTP ${res.status}`);
          return;
        }

        setResult(data);

        if (data.status === "fail") {
          setMessage(data.message);
          setPhase("fail");
          onLog("camera_upload", "QUALITY_CHECK_FAIL", data.message);
        } else {
          setMessage(data.message);
          setPhase("success");
        }
      } catch (err: any) {
        setMessage("Something went wrong — try again.");
        setPhase("fail");
        onLog("camera_upload", "API_ERROR", err.message);
      }
    },
    [onLog]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file) handleFile(file);
    },
    [handleFile]
  );

  const confirmAdd = () => {
    if (!result || !ready) return;
    if (choice.changedFromAi) {
      track("category_changed_before_save", {
        channel: "camera",
        from_category: choice.aiCategory,
        from_type: choice.aiSub.slice(0, 60),
        to_category: category,
        to_type: subCategory,
      });
    }
    const colorLabel = result.colors && result.colors[0] ? result.colors[0] : "";
    onAddItem(
      {
        name: choice.changedFromAi
          ? nameFromType(result.brand, result.colors, subCategory)
          : result.name || subCategory + " (" + colorLabel + ")",
        category: category,
        sub_category: subCategory,
        sub_category_confidence: choice.overridden ? "high" : result.sub_category_confidence,
        colors: result.colors,
        pattern: result.pattern,
        fit: result.fit,
        brand: result.brand || "Unknown",
        material: result.material || "",
        category_source: categorySourceFor("camera", { userChanged: choice.changedFromAi || (choice.overridden && !choice.aiCategory) }),
        source_signals: ["image"],
        badge: "Camera Upload",
      },
      preview || undefined,
      { file: photoFile || undefined, raw: result }
    );
    setPhase("done");
    setTimeout(() => {
      setPhase("idle");
      setPreview(null);
      setResult(null);
      choice.reset();
      setMessage("");
    }, 2000);
  };

  const reset = () => {
    setPhase("idle");
    setPreview(null);
    setResult(null);
    choice.reset();
    setMessage("");
  };

  return (
    <div className="space-y-4">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files && e.target.files[0];
          if (file) handleFile(file);
        }}
      />

      {phase === "idle" && (
        <div
          className="border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer transition-all"
          style={{ borderColor: "var(--warm-grey)" }}
          onClick={() => fileRef.current && fileRef.current.click()}
          onDrop={handleDrop}
          onDragOver={(e) => e.preventDefault()}
        >
          <Upload size={28} color="var(--mid-grey)" className="mx-auto mb-3" />
          <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
            Tap to take a photo or upload from gallery
          </p>
          <p className="text-xs mt-1" style={{ color: "var(--mid-grey)" }}>
            Camera · Gallery · Drag & Drop
          </p>
          <div className="flex justify-center gap-4 mt-4">
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (fileRef.current) {
                  fileRef.current.setAttribute("capture", "environment");
                  fileRef.current.click();
                }
              }}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg"
              style={{ background: "var(--emerald)", color: "#F7F4EE" }}
            >
              <Camera size={12} /> Camera
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (fileRef.current) {
                  fileRef.current.removeAttribute("capture");
                  fileRef.current.click();
                }
              }}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg"
              style={{
                background: "var(--faint)",
                border: "1px solid var(--warm-grey)",
                color: "var(--mid-grey)",
              }}
            >
              <Upload size={12} /> Gallery
            </button>
          </div>
        </div>
      )}

      {preview && phase !== "idle" && (
        <div className="relative rounded-2xl overflow-hidden" style={{ maxHeight: 300 }}>
          <img
            src={preview}
            alt="Uploaded garment"
            className="w-full object-cover"
            style={{ maxHeight: 300 }}
          />
          {phase === "loading" && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-3"
              style={{ background: "rgba(26,48,40,0.8)" }}
            >
              <div
                className="w-8 h-8 rounded-full border-2 spin-anim"
                style={{ borderColor: "#B8956A", borderTopColor: "transparent" }}
              />
              <p className="text-sm" style={{ color: "#F7F4EE" }}>
                {message}
              </p>
              <div className="scan-line" style={{ position: "absolute", top: 0, left: 0, right: 0 }} />
            </div>
          )}
          {phase !== "loading" && (
            <button
              onClick={reset}
              className="absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center"
              style={{ background: "rgba(0,0,0,0.5)" }}
            >
              <X size={12} color="white" />
            </button>
          )}
        </div>
      )}

      {phase === "fail" && (
        <div
          className="rounded-2xl p-4 flex items-start gap-3 fade-in"
          style={{ background: "var(--error-bg)", border: "1px solid #F5C0C0" }}
        >
          <AlertTriangle size={16} color="var(--error-ink)" className="flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm" style={{ color: "var(--error-ink)" }}>
              {message}
            </p>
            <button
              onClick={reset}
              className="flex items-center gap-1 text-xs mt-2"
              style={{ color: "var(--mid-grey)" }}
            >
              <RotateCcw size={10} /> Try again
            </button>
          </div>
        </div>
      )}

      {phase === "success" && result && (
        <div className="space-y-3 fade-in">
          <div
            className="rounded-2xl p-4"
            style={{ background: "var(--success-bg)", border: "1px solid #C0D4CC" }}
          >
            <div className="flex items-center gap-2 mb-3">
              <CheckCircle size={15} color="var(--emerald-bright)" />
              <p className="text-sm font-medium" style={{ color: "var(--emerald)" }}>
                Item classified
              </p>
            </div>
            <div className="grid grid-cols-2 gap-y-2 gap-x-4">
              {[
                ["Name", choice.changedFromAi ? nameFromType(result.brand, result.colors, subCategory) : result.name],
                ["Category", (category || "—") + " → " + (subCategory || "—")],
                ["Colors", result.colors ? result.colors.join(", ") : ""],
                ["Pattern", result.pattern],
                ["Fit", result.fit || "—"],
                ["Brand", realBrand(result.brand) || "No brand (add it after saving)"],
                ["Material", result.material || "—"],
              ].map((pair) => (
                <div key={pair[0] as string}>
                  <p className="text-xs uppercase tracking-wider" style={{ color: "var(--mid-grey)" }}>
                    {pair[0]}
                  </p>
                  <p className="text-xs font-medium" style={{ color: "var(--ink)" }}>
                    {pair[1]}
                  </p>
                </div>
              ))}
            </div>
            {result.sub_category_confidence === "low" && (
              <p className="text-xs mt-2" style={{ color: "#92400E" }}>
                ⚠ Sub-category confidence is low — you can edit after adding
              </p>
            )}
          </div>
          <ConfirmCategory choice={choice} lowConfidence={false} />
          <button
            onClick={confirmAdd}
            disabled={!ready}
            className="w-full py-3 rounded-xl text-sm font-medium"
            style={{
              background: "var(--emerald)",
              color: "#F7F4EE",
              opacity: ready ? 1 : 0.4,
              cursor: ready ? "pointer" : "not-allowed",
            }}
          >
            Add to Closet ✓
          </button>
        </div>
      )}

      {phase === "done" && (
        <div className="text-center py-8 fade-in">
          <CheckCircle size={28} color="var(--emerald-bright)" className="mx-auto mb-2" />
          <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
            Added to your closet. ✓
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Channel B: Tag Scanner ───────────────────────────────────────────────────

// True when the scan read at least one detail that only a label carries.
// Brand alone does not count: the model can read it off a logo on the garment.
function hasTagDetails(result: TagScanResponse): boolean {
  const x = result.extracted;
  if (!x) return false;
  const filled = (v: string | null | undefined) => {
    const s = (v || "").trim().toLowerCase();
    return s !== "" && s !== "n/a" && s !== "unknown" && s !== "null" && s !== "none";
  };
  return [x.reference, x.rn_number, x.barcode, x.composition, x.size_raw, x.country].some(filled);
}

function ChannelB({
  onAddItem,
  onLog,
  onUseCamera,
  defaultUnits,
}: {
  onAddItem: (
    item: Partial<ClosetItem>,
    imageUrl?: string,
    meta?: AddMeta
  ) => void;
  onLog: (method: string, exc: string, detail: string) => void;
  onUseCamera?: () => void;
  defaultUnits?: SizeUnits;
}) {
  const [units, setUnits] = useState<SizeUnits>(() => readSizeUnits(defaultUnits || "imperial"));
  const changeUnits = (u: SizeUnits) => {
    setUnits(u);
    saveSizeUnits(u);
  };
  const [phase, setPhase] = useState<"idle" | "loading" | "result" | "done">("idle");
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<TagScanResponse | null>(null);
  const [message, setMessage] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const cls = result && result.classification ? result.classification : null;
  const choice = useCategoryChoice(cls ? cls.category : null, cls ? cls.sub_category : null);
  const { category, subCategory, ready } = choice;
  // The label rarely prints the garment type; anything not read from it is low confidence.
  const lowConfidence = !!cls && !!choice.aiCategory && !choice.overridden && cls.category_source !== "label";
  const sizeInfo = describeSize(result ? result.extracted : null, category, units);
  // A real label with no style code, barcode or brand (e.g. composition or care only).
  const careOnly = !!result && result.status === "care_only";
  // Set when the person chooses "Save without brand" on a care_only result.
  const [saveNoBrand, setSaveNoBrand] = useState(false);
  // Optional size and fit in that step, prefilled from the tag read.
  const [nbSize, setNbSize] = useState("");
  const [nbSystem, setNbSystem] = useState("letter");
  const [nbFit, setNbFit] = useState("");
  const startSaveNoBrand = () => {
    const tag = sizeFieldsFromTag(result ? result.extracted : null, category) as { size?: string | null; size_system?: string | null };
    setNbSize(tag.size || "");
    setNbSystem(tag.size_system && SIZE_SYSTEMS.includes(tag.size_system) ? tag.size_system : "letter");
    setNbFit(fitOption(result && result.classification ? result.classification.fit : ""));
    setSaveNoBrand(true);
  };
  // The server says "not_a_tag" first; the label-details check stays as a safety net.
  const notATag =
    !!result &&
    result.status !== "unreadable" &&
    !careOnly &&
    ((result.status as string) === "not_a_tag" || !hasTagDetails(result));

  const handleFile = useCallback(
    async (file: File) => {
      const objectUrl = URL.createObjectURL(file);
      setPreview(objectUrl);
      choice.reset();
      setSaveNoBrand(false);
      setPhase("loading");
      setMessage("Reading tag…");

      try {
        const { base64, mediaType } = await compressImage(file);
        const res = await authFetch("/api/tag-scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: base64,
            mediaType,
          }),
        });

        const data: TagScanResponse = await res.json();

        // Errors from the access gate (daily limit, bad request) carry only an
        // "error" field. Show them in the existing red error box.
        if (!res.ok && !data.status) {
          const errText = (data as any).error || "Scan failed — try again.";
          setResult({ status: "unreadable", message: errText } as TagScanResponse);
          setMessage(errText);
          setPhase("result");
          onLog("tag_scan", "API_ERROR", errText);
          return;
        }

        setResult(data);
        setMessage(data.message || "Scan completed, but the result was unexpectedly empty — try again.");
        setPhase("result");

        if (data.status === "unreadable") {
          onLog("tag_scan", "OCR_LOW_CONFIDENCE", data.message);
        } else if (data.status === "not_a_tag") {
          onLog("tag_scan", "NOT_A_TAG", "AI says the photo is not a clothing tag");
        } else if (data.status === "care_only") {
          // Field names only, never their values.
          const x = data.extracted;
          const present = x
            ? ([
                ["rn", x.rn_number],
                ["ca", x.ca_number],
                ["size", x.size_printed || x.size_raw],
                ["country", x.country],
                ["composition", x.composition],
              ] as [string, string | undefined][])
                .filter((p) => (p[1] || "").trim() !== "")
                .map((p) => p[0])
            : [];
          const cl = data.classification;
          onLog(
            "tag_scan",
            "CARE_ONLY",
            "No style code, barcode or brand; confidence=" +
              ((cl && cl.sub_category_confidence) || "none") +
              "; present=" + (present.join(",") || "none")
          );
        } else if (!hasTagDetails(data)) {
          onLog("tag_scan", "NOT_A_TAG", "Scan returned no label details (reference, RN, barcode, composition, size, country)");
        }
      } catch (err: any) {
        setMessage("Scan failed — try better lighting or a closer shot.");
        setPhase("result");
        onLog("tag_scan", "API_ERROR", err.message);
      }
    },
    [onLog]
  );

  const confirmAdd = () => {
    if (!result || !result.classification) {
      setMessage(
        "Couldn't extract enough detail to save this item — try a clearer, closer shot of the tag."
      );
      onLog("tag_scan", "MISSING_CLASSIFICATION", "confirmAdd called with no classification data");
      return;
    }
    if (notATag || (careOnly && !saveNoBrand) || !ready) return;
    if (choice.changedFromAi) {
      track("category_changed_before_save", {
        channel: "tag",
        from_category: choice.aiCategory,
        from_type: choice.aiSub.slice(0, 60),
        to_category: category,
        to_type: subCategory,
      });
    }
    const c = result.classification;
    const tagSize = sizeFieldsFromTag(result.extracted, category);
    // "Save without brand": size and fit as shown in the step. The tag's size
    // left as read keeps size_source "label" (like the other tag paths); a
    // size typed or changed by the person is "user"; an emptied size is none.
    let noBrandFields: Partial<ClosetItem> = {};
    if (careOnly) {
      const typed = nbSize.trim();
      const asRead = typed === (tagSize.size || "") && (!typed || nbSystem === (tagSize.size_system || "letter"));
      noBrandFields = {
        fit: nbFit || null,
        // Picked or confirmed by the person in this step.
        category_source: "user",
        ...(asRead
          ? {}
          : {
              size: typed || null,
              size_system: typed ? nbSystem : null,
              size_equivalents: null,
              size_evidence: null,
              size_source: typed ? ("user" as const) : null,
            }),
      };
    }
    onAddItem({
      // Care-only labels: the model's name is often just the composition, so
      // build it from colour + type. Brand stays empty (stored as "Unknown",
      // like Camera and Manual items without a brand); no lookup.
      name: choice.changedFromAi || careOnly
        ? nameFromType(careOnly ? "" : result.extracted && result.extracted.brand, c.colors, subCategory)
        : c.name || subCategory + " (Tag Scan)",
      category: category,
      sub_category: subCategory,
      sub_category_confidence: choice.overridden ? "high" : c.sub_category_confidence,
      colors: c.colors,
      pattern: c.pattern,
      fit: c.fit,
      brand: careOnly ? "" : (result.extracted && result.extracted.brand) || "Unknown",
      // Read from the label: a brand here is the label's ("label"), never
      // replaced by the lookup. The codes start the lookup after saving.
      brand_source: !careOnly && hasBrand(result.extracted && result.extracted.brand) ? "label" : null,
      style_code: (result.extracted && result.extracted.reference) || null,
      color_code: (result.decoded && result.decoded.color_code) || null,
      barcode: (result.extracted && result.extracted.barcode) || null,
      material: c.material || (result.extracted && result.extracted.composition) || "",
      source_signals: ["tag_scan"],
      badge: "Digitized via Tag",
      category_source: categorySourceFor("tag", {
        aiSource: c.category_source,
        userChanged: choice.changedFromAi || (choice.overridden && !choice.aiCategory),
      }),
      ...tagSize,
      ...noBrandFields,
    }, undefined, { raw: result });
    setPhase("done");
    setTimeout(() => {
      setPhase("idle");
      setPreview(null);
      setResult(null);
      choice.reset();
      setSaveNoBrand(false);
      setMessage("");
    }, 2000);
  };

  const reset = () => {
    setPhase("idle");
    setPreview(null);
    setResult(null);
    choice.reset();
    setSaveNoBrand(false);
    setMessage("");
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl p-3" style={{ background: "var(--emerald)" }}>
        <div className="flex items-center gap-2 mb-1">
          <Scan size={13} color="#B8956A" />
          <p className="text-xs font-medium" style={{ color: "#F7F4EE" }}>
            Tag Intelligence Engine
          </p>
        </div>
        <p className="text-xs leading-relaxed" style={{ color: "rgba(181,175,164,0.8)" }}>
          Take a close-up photo of the inner clothing label. Works with Inditex barcodes (Zara, Mango, Pull&Bear), RN/RUC numbers, SKU codes, and care labels.
        </p>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files && e.target.files[0];
          if (file) handleFile(file);
        }}
      />

      {phase === "idle" && (
        <div
          className="border-2 border-dashed rounded-2xl p-8 text-center cursor-pointer"
          style={{ borderColor: "var(--warm-grey)" }}
          onClick={() => fileRef.current && fileRef.current.click()}
        >
          <Tag size={28} color="var(--mid-grey)" className="mx-auto mb-3" />
          <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
            Photograph the inner label
          </p>
          <p className="text-xs mt-1" style={{ color: "var(--mid-grey)" }}>
            Get close, ensure good lighting
          </p>
          <div className="flex justify-center gap-3 mt-4">
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (fileRef.current) {
                  fileRef.current.setAttribute("capture", "environment");
                  fileRef.current.click();
                }
              }}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg"
              style={{ background: "var(--emerald)", color: "#F7F4EE" }}
            >
              <Camera size={12} /> Scan Tag
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (fileRef.current) {
                  fileRef.current.removeAttribute("capture");
                  fileRef.current.click();
                }
              }}
              className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg"
              style={{
                background: "var(--faint)",
                border: "1px solid var(--warm-grey)",
                color: "var(--mid-grey)",
              }}
            >
              <Upload size={12} /> Upload Photo
            </button>
          </div>
        </div>
      )}

      {preview && phase !== "idle" && (
        <div className="relative rounded-2xl overflow-hidden" style={{ maxHeight: 250 }}>
          <img src={preview} alt="Tag" className="w-full object-cover" style={{ maxHeight: 250 }} />
          {phase === "loading" && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-3"
              style={{ background: "rgba(26,48,40,0.85)" }}
            >
              <div
                className="w-8 h-8 rounded-full border-2 spin-anim"
                style={{ borderColor: "#B8956A", borderTopColor: "transparent" }}
              />
              <p className="text-sm" style={{ color: "#F7F4EE" }}>
                {message}
              </p>
            </div>
          )}
          <button
            onClick={reset}
            className="absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center"
            style={{ background: "rgba(0,0,0,0.5)" }}
          >
            <X size={12} color="white" />
          </button>
        </div>
      )}

      {phase === "result" && result && (
        <div className="space-y-3 fade-in">
          {result.status === "unreadable" ? (
            <div
              className="rounded-2xl p-4"
              style={{ background: "var(--error-bg)", border: "1px solid #F5C0C0" }}
            >
              <p className="text-sm" style={{ color: "var(--error-ink)" }}>
                {result.message}
              </p>
              <button
                onClick={reset}
                className="flex items-center gap-1 text-xs mt-2"
                style={{ color: "var(--mid-grey)" }}
              >
                <RotateCcw size={10} /> Try again
              </button>
            </div>
          ) : careOnly ? (
            <div
              className="rounded-2xl p-4"
              style={{ background: "#FFFBEB", border: "1px solid #FDE68A" }}
            >
              <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                {result.message}
              </p>
              <div className="flex flex-wrap items-center gap-4 mt-3">
                <button
                  onClick={reset}
                  className="px-4 py-2 rounded-xl text-xs font-medium"
                  style={{ background: "var(--emerald)", color: "#F7F4EE" }}
                >
                  Scan another label
                </button>
                {!saveNoBrand && result.classification && (
                  <button
                    onClick={startSaveNoBrand}
                    className="text-xs underline"
                    style={{ color: "var(--mid-grey)" }}
                  >
                    Save without brand
                  </button>
                )}
                {onUseCamera && (
                  <button
                    onClick={onUseCamera}
                    className="text-xs"
                    style={{ color: "var(--mid-grey)" }}
                  >
                    Use Camera instead
                  </button>
                )}
              </div>
              {saveNoBrand && result.classification && (
                <div className="space-y-3 mt-4 pt-3" style={{ borderTop: "1px solid rgba(0,0,0,0.06)" }}>
                  <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
                    Saved without a brand. The type is a guess from the photo: please confirm it.
                  </p>
                  <ConfirmCategory choice={choice} lowConfidence={true} />
                  <div className="space-y-2">
                    <p className="text-xs uppercase tracking-wider font-medium" style={{ color: "var(--mid-grey)" }}>
                      Size and fit (optional)
                    </p>
                    <SizeInputs printed={nbSize} system={nbSystem} onPrinted={setNbSize} onSystem={setNbSystem} />
                    <label className="block text-xs" style={{ color: "var(--mid-grey)" }}>
                      Fit
                      <FitSelect value={nbFit} onChange={setNbFit} compact />
                    </label>
                  </div>
                  <button
                    onClick={confirmAdd}
                    disabled={!ready}
                    className="w-full py-3 rounded-xl text-sm font-medium"
                    style={{
                      background: "var(--emerald)",
                      color: "#F7F4EE",
                      opacity: ready ? 1 : 0.4,
                      cursor: ready ? "pointer" : "not-allowed",
                    }}
                  >
                    Add to Closet without brand
                  </button>
                </div>
              )}
            </div>
          ) : notATag ? (
            <div
              className="rounded-2xl p-4"
              style={{ background: "#FFFBEB", border: "1px solid #FDE68A" }}
            >
              <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                This doesn't look like a clothing tag.
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--mid-grey)" }}>
                Tag Scan reads the label inside the garment. To add the item from a photo of it, use Camera.
              </p>
              <div className="flex items-center gap-4 mt-3">
                {onUseCamera && (
                  <button
                    onClick={onUseCamera}
                    className="px-4 py-2 rounded-xl text-xs font-medium"
                    style={{ background: "var(--emerald)", color: "#F7F4EE" }}
                  >
                    Use Camera instead
                  </button>
                )}
                <button
                  onClick={reset}
                  className="flex items-center gap-1 text-xs"
                  style={{ color: "var(--mid-grey)" }}
                >
                  <RotateCcw size={10} /> Scan a tag
                </button>
              </div>
            </div>
          ) : (
            <>
              <div
                className="rounded-2xl p-4"
                style={{
                  background: result.status === "partial" ? "#FFFBEB" : "var(--success-bg)",
                  border: "1px solid " + (result.status === "partial" ? "#FDE68A" : "#C0D4CC"),
                }}
              >
                <div className="flex items-center gap-2 mb-3">
                  <CheckCircle size={15} color={result.status === "partial" ? "#D97706" : "var(--emerald-bright)"} />
                  <p className="text-sm font-medium" style={{ color: "var(--emerald)" }}>
                    {result.status === "partial" ? "Partial read" : "Tag decoded"} ✓
                  </p>
                  {result.discontinued_likely && (
                    <span
                      className="ml-auto text-xs px-2 py-0.5 rounded-full"
                      style={{ background: "#FEF3C7", color: "#92400E" }}
                    >
                      Likely discontinued
                    </span>
                  )}
                </div>

                {result.extracted && (
                  <div className="space-y-1.5 mb-3">
                    <p className="text-xs uppercase tracking-wider font-medium" style={{ color: "var(--mid-grey)" }}>
                      Extracted
                    </p>
                    {[
                      ["Brand", realBrand(result.extracted.brand)],
                      ["Reference", result.extracted.reference],
                      ["Composition", result.extracted.composition],
                      ["Country", result.extracted.country],
                      ["Size", sizeInfo.main],
                    ]
                      .filter((pair) => pair[1])
                      .map((pair) => (
                        <div key={pair[0] as string} className="flex justify-between text-xs">
                          <span style={{ color: "var(--mid-grey)" }}>{pair[0]}</span>
                          <span className="font-medium" style={{ color: "var(--ink)" }}>
                            {pair[1]}
                          </span>
                        </div>
                      ))}
                    {sizeInfo.also && (
                      <p className="text-right" style={{ color: "var(--mid-grey)", fontSize: 11 }}>
                        Also: {sizeInfo.also}
                      </p>
                    )}
                    {sizeInfo.fits && (
                      <div className="flex justify-between items-center gap-3 text-xs">
                        <span style={{ color: "var(--mid-grey)" }}>Fits</span>
                        <span className="flex items-center gap-2 text-right">
                          <span className="font-medium" style={{ color: "var(--ink)" }}>
                            {sizeInfo.fits}
                          </span>
                          <span
                            className="flex rounded-full overflow-hidden shrink-0"
                            style={{ border: "1px solid var(--warm-grey)" }}
                          >
                            {(["metric", "imperial"] as SizeUnits[]).map((u) => (
                              <button
                                key={u}
                                type="button"
                                aria-pressed={units === u}
                                onClick={() => changeUnits(u)}
                                className="px-2 py-0.5"
                                style={{
                                  background: units === u ? "var(--emerald)" : "white",
                                  color: units === u ? "#F7F4EE" : "var(--mid-grey)",
                                }}
                              >
                                {u === "metric" ? "cm" : "in"}
                              </button>
                            ))}
                          </span>
                        </span>
                      </div>
                    )}
                    {result.decoded && result.decoded.color_from_ref && (
                      <div className="flex justify-between text-xs">
                        <span style={{ color: "var(--mid-grey)" }}>Color (from ref)</span>
                        <span className="font-medium" style={{ color: "var(--emerald-bright)" }}>
                          {result.decoded.color_from_ref} ({result.decoded.color_code})
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {result.classification && (
                  <div className="space-y-1.5 pt-3" style={{ borderTop: "1px solid rgba(0,0,0,0.06)" }}>
                    <p className="text-xs uppercase tracking-wider font-medium" style={{ color: "var(--mid-grey)" }}>
                      Classification
                    </p>
                    {[
                      ["Category", (category || "—") + " → " + (subCategory || "—")],
                      ["Colors", result.classification.colors ? result.classification.colors.join(", ") : ""],
                      ["Pattern", result.classification.pattern],
                      ["Fit", result.classification.fit || "—"],
                    ].map((pair) => (
                      <div key={pair[0] as string} className="flex justify-between text-xs">
                        <span style={{ color: "var(--mid-grey)" }}>{pair[0]}</span>
                        <span className="font-medium" style={{ color: "var(--ink)" }}>
                          {pair[1]}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {result.search && result.search.query && (
                  <div className="mt-3 pt-3" style={{ borderTop: "1px solid rgba(0,0,0,0.06)" }}>
                    <p className="text-xs uppercase tracking-wider font-medium mb-1.5" style={{ color: "var(--mid-grey)" }}>
                      Find this item online
                    </p>
                    <a
                      href={buildShopSearchUrl(result.search.query)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 text-xs"
                      style={{ color: "var(--emerald-bright)" }}
                    >
                      <ExternalLink size={10} /> Search: {result.search.query}
                    </a>
                  </div>
                )}
              </div>

              {result.classification && <ConfirmCategory choice={choice} lowConfidence={lowConfidence} />}

              <button
                onClick={confirmAdd}
                disabled={!!result.classification && !ready}
                className="w-full py-3 rounded-xl text-sm font-medium"
                style={{
                  background: "var(--emerald)",
                  color: "#F7F4EE",
                  opacity: !result.classification || ready ? 1 : 0.4,
                  cursor: !result.classification || ready ? "pointer" : "not-allowed",
                }}
              >
                Add to Closet ✓
              </button>
            </>
          )}
        </div>
      )}

      {phase === "done" && (
        <div className="text-center py-8 fade-in">
          <CheckCircle size={28} color="var(--emerald-bright)" className="mx-auto mb-2" />
          <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
            Added to your closet. ✓
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Channel C: Brand Import ──────────────────────────────────────────────────

function ChannelC({
  onLog,
}: {
  onLog: (method: string, exc: string, detail: string) => void;
}) {
  const [selected, setSelected] = useState<(typeof BRANDS)[0] | null>(null);
  const [step, setStep] = useState<"brands" | "instructions" | "redirected">("brands");

  const handleBrand = (brand: (typeof BRANDS)[0]) => {
    setSelected(brand);
    setStep("instructions");
  };

  const goToBrand = () => {
    if (!selected) return;
    window.open(selected.url, "_blank");
    setStep("redirected");
  };

  if (step === "brands") {
    return (
      <div className="space-y-4">
        <div
          className="rounded-xl p-3"
          style={{ background: "var(--faint)", border: "1px solid var(--warm-grey)" }}
        >
          <p className="text-xs leading-relaxed" style={{ color: "var(--mid-grey)" }}>
            Select a brand to get guided instructions for exporting your purchase history. You will be directed to the brand's website to find your order history.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {BRANDS.map((b) => (
            <button
              key={b.name}
              onClick={() => handleBrand(b)}
              className="p-4 rounded-2xl flex flex-col items-center gap-2 transition-all"
              style={{ background: "white", border: "1px solid var(--warm-grey)" }}
            >
              <div
                className="w-10 h-10 rounded-lg flex items-center justify-center text-xs font-bold"
                style={{ background: b.bg, color: "white" }}
              >
                {b.abbr}
              </div>
              <span className="text-xs font-medium" style={{ color: "var(--ink)" }}>
                {b.name}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (step === "instructions" && selected) {
    const steps = [
      "Go to " + selected.name + "'s website and sign in to your account",
      "Navigate to My Account → Orders or Purchase History",
      "Find the items you want to add to your Digital Closet",
      "Note the item name, reference number, and any details shown",
      "Come back here and use Tag Scan or Manual entry to add them",
    ];
    return (
      <div className="space-y-4 fade-up">
        <button
          onClick={() => setStep("brands")}
          className="text-xs flex items-center gap-1"
          style={{ color: "var(--mid-grey)" }}
        >
          ← Back
        </button>
        <div
          className="rounded-2xl p-4 space-y-4"
          style={{ background: "white", border: "1px solid var(--warm-grey)" }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center text-xs font-bold"
              style={{ background: selected.bg, color: "white" }}
            >
              {selected.abbr}
            </div>
            <div>
              <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                Import from {selected.name}
              </p>
              <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
                Follow these steps on their website
              </p>
            </div>
          </div>
          <div className="space-y-2">
            {steps.map((stepText, i) => (
              <div key={i} className="flex gap-3 text-sm">
                <span
                  className="w-5 h-5 rounded-full flex-shrink-0 flex items-center justify-center text-xs font-medium mt-0.5"
                  style={{ background: "var(--emerald)", color: "#F7F4EE" }}
                >
                  {i + 1}
                </span>
                <p style={{ color: "var(--ink)" }}>{stepText}</p>
              </div>
            ))}
          </div>
          <button
            onClick={goToBrand}
            className="w-full py-3 rounded-xl text-sm font-medium flex items-center justify-center gap-2"
            style={{ background: "var(--emerald)", color: "#F7F4EE" }}
          >
            <ExternalLink size={14} /> Open {selected.name} Website
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 fade-up">
      <div
        className="rounded-2xl p-4"
        style={{ background: "var(--success-bg)", border: "1px solid #C0D4CC" }}
      >
        <div className="flex items-center gap-2 mb-2">
          <ExternalLink size={14} color="var(--emerald-bright)" />
          <p className="text-sm font-medium" style={{ color: "var(--emerald)" }}>
            {selected ? selected.name : ""} opened in new tab
          </p>
        </div>
        <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
          Once you have found your items on {selected ? selected.name : ""}'s website, come back and use{" "}
          <strong>Tag Scan</strong> or <strong>Manual Entry</strong> to add them to your closet.
        </p>
      </div>
      <button
        onClick={() => {
          setStep("brands");
          setSelected(null);
        }}
        className="w-full py-2.5 rounded-xl text-sm"
        style={{
          background: "var(--faint)",
          border: "1px solid var(--warm-grey)",
          color: "var(--mid-grey)",
        }}
      >
        Import from another brand
      </button>
    </div>
  );
}

// ─── Channel D: Manual Entry ──────────────────────────────────────────────────

function ChannelD({
  onAddItem,
}: {
  onAddItem: (item: Partial<ClosetItem>) => void;
}) {
  const [step, setStep] = useState<"category" | "subcat" | "details" | "done">("category");
  const [selectedCat, setSelectedCat] = useState<(typeof MANUAL_CATEGORIES)[0] | null>(null);
  const [selectedSub, setSelectedSub] = useState("");
  const [form, setForm] = useState({
    name: "",
    brand: "",
    colors: [] as string[],
    pattern: "Solid",
    fit: "",
    material: "",
  });

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));
  const toggleColor = (c: string) => {
    const cur = form.colors;
    if (cur.indexOf(c) >= 0) {
      set("colors", cur.filter((x) => x !== c));
    } else if (cur.length < 2) {
      set("colors", cur.concat([c]));
    }
  };

  const submit = () => {
    const fallbackName = selectedSub + " (" + (form.colors[0] || (selectedCat ? selectedCat.category : "Item")) + ")";
    onAddItem({
      name: form.name || fallbackName,
      category: selectedCat ? selectedCat.category : "",
      sub_category: selectedSub,
      sub_category_confidence: "high",
      colors: form.colors.length > 0 ? form.colors : ["Black"],
      pattern: form.pattern,
      fit: form.fit || null,
      brand: form.brand || "Unknown",
      material: form.material || "",
      category_source: categorySourceFor("manual"),
      source_signals: ["manual"],
      badge: "Manually Cataloged",
    });
    setStep("done");
    setTimeout(() => {
      setStep("category");
      setSelectedCat(null);
      setSelectedSub("");
      setForm({ name: "", brand: "", colors: [], pattern: "Solid", fit: "", material: "" });
    }, 2000);
  };

  if (step === "category") {
    return (
      <div className="space-y-3">
        <p className="text-xs uppercase tracking-widest font-medium" style={{ color: "var(--mid-grey)" }}>
          What type of item?
        </p>
        <div className="grid grid-cols-2 gap-2">
          {MANUAL_CATEGORIES.map((cat) => (
            <button
              key={cat.category}
              onClick={() => {
                setSelectedCat(cat);
                setStep("subcat");
              }}
              className="flex items-center gap-3 p-3 rounded-xl text-left transition-all"
              style={{ background: "white", border: "1px solid var(--warm-grey)" }}
            >
              <span className="text-2xl">{CATEGORY_ICONS[cat.category] || "👗"}</span>
              <span className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                {cat.category}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (step === "subcat" && selectedCat) {
    return (
      <div className="space-y-3 fade-up">
        <button
          onClick={() => setStep("category")}
          className="text-xs flex items-center gap-1"
          style={{ color: "var(--mid-grey)" }}
        >
          ← Back
        </button>
        <p className="text-xs uppercase tracking-widest font-medium" style={{ color: "var(--mid-grey)" }}>
          {selectedCat.category} — What style?
        </p>
        <div className="grid grid-cols-2 gap-2">
          {selectedCat.subCategories.map((sub) => (
            <button
              key={sub}
              onClick={() => {
                setSelectedSub(sub);
                setStep("details");
              }}
              className="p-3 rounded-xl text-sm text-left transition-all"
              style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--ink)" }}
            >
              {sub}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (step === "details") {
    const fields = [
      { k: "name", label: "Item Name", ph: "e.g. Black " + selectedSub },
      { k: "brand", label: "Brand", ph: "e.g. Zara" },
      { k: "material", label: "Material", ph: "e.g. 100% Cotton" },
    ];
    return (
      <div className="space-y-4 fade-up">
        <button
          onClick={() => setStep("subcat")}
          className="text-xs flex items-center gap-1"
          style={{ color: "var(--mid-grey)" }}
        >
          ← Back
        </button>
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl" style={{ background: "var(--success-bg)" }}>
          <span className="text-lg">{CATEGORY_ICONS[selectedCat ? selectedCat.category : ""] || "👗"}</span>
          <p className="text-sm font-medium" style={{ color: "var(--emerald)" }}>
            {selectedSub}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {fields.map((f) => (
            <div key={f.k} className={f.k === "name" ? "col-span-2" : ""}>
              <label className="text-xs uppercase tracking-widest font-medium block mb-1" style={{ color: "var(--mid-grey)" }}>
                {f.label}
              </label>
              <input
                value={form[f.k as keyof typeof form] as string}
                onChange={(e) => set(f.k, e.target.value)}
                placeholder={f.ph}
                className="w-full px-3 py-2 rounded-xl text-sm focus:outline-none"
                style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--ink)" }}
              />
            </div>
          ))}
        </div>

        <div>
          <label className="text-xs uppercase tracking-widest font-medium block mb-2" style={{ color: "var(--mid-grey)" }}>
            Colors (max 2)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {COLORS_LIST.map((c) => (
              <button
                key={c}
                onClick={() => toggleColor(c)}
                className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-full transition-all"
                style={
                  form.colors.indexOf(c) >= 0
                    ? { background: "var(--emerald)", color: "#F7F4EE" }
                    : { background: "white", border: "1px solid var(--warm-grey)", color: "var(--mid-grey)" }
                }
              >
                <span className="w-2 h-2 rounded-full" style={{ background: COLOR_HEX[c] || "#ccc" }} />
                {c}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs uppercase tracking-widest font-medium block mb-1" style={{ color: "var(--mid-grey)" }}>
              Pattern
            </label>
            <select
              value={form.pattern}
              onChange={(e) => set("pattern", e.target.value)}
              className="w-full px-3 py-2 rounded-xl text-sm focus:outline-none"
              style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--ink)" }}
            >
              {PATTERNS.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs uppercase tracking-widest font-medium block mb-1" style={{ color: "var(--mid-grey)" }}>
              Fit
            </label>
            <FitSelect value={form.fit} onChange={(v) => set("fit", v)} />
          </div>
        </div>

        <button
          onClick={submit}
          className="w-full py-3 rounded-xl text-sm font-medium"
          style={{ background: "var(--emerald)", color: "#F7F4EE" }}
        >
          Add to Closet ✓
        </button>
      </div>
    );
  }

  return (
    <div className="text-center py-8 fade-in">
      <CheckCircle size={28} color="var(--emerald-bright)" className="mx-auto mb-2" />
      <p className="text-sm font-medium" style={{ color: "var(--ink)" }}>
        Added to your closet. ✓
      </p>
    </div>
  );
}

// ─── Closet Grid ──────────────────────────────────────────────────────────────

function ClosetGrid({
  items,
  photoUrls,
  loadPhoto,
  saveState,
  onRemove,
  onReclassify,
  onSaveSize,
  onSaveBrand,
  onSaveFit,
  onFindItem,
  onAcceptPicture,
  onRemoveSuggestion,
  shopsFor,
  defaultUnits,
}: {
  items: ClosetItem[];
  photoUrls: Record<string, string>;
  loadPhoto: (id: string) => void;
  saveState: Record<string, "saving" | "failed">;
  onRemove: (item: ClosetItem) => Promise<boolean>;
  onReclassify: (item: ClosetItem, category: string, subCategory: string) => Promise<ClosetItem>;
  onSaveSize: (
    item: ClosetItem,
    size: { printed: string | null; system: string | null },
    fit: FitCm
  ) => Promise<ClosetItem>;
  onSaveBrand: (item: ClosetItem, brand: string) => Promise<ClosetItem>;
  onSaveFit: (item: ClosetItem, fit: string) => Promise<ClosetItem>;
  onFindItem: (item: ClosetItem) => Promise<{ item: ClosetItem; note: string; brandSuggestion: string }>;
  onAcceptPicture: (item: ClosetItem, suggestionId: string) => Promise<ClosetItem>;
  onRemoveSuggestion: (item: ClosetItem, suggestionId: string) => Promise<ClosetItem>;
  shopsFor: string | null;
  defaultUnits?: SizeUnits;
}) {
  const [selected, setSelected] = useState<ClosetItem | null>(null);
  const [units, setUnits] = useState<SizeUnits>(() => readSizeUnits(defaultUnits || "imperial"));
  const changeUnits = (u: SizeUnits) => {
    setUnits(u);
    saveSizeUnits(u);
  };
  const [changingType, setChangingType] = useState(false);
  const [notice, setNotice] = useState("");

  // The "Moved to <folder>" confirmation disappears after a moment.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 2500);
    return () => clearTimeout(t);
  }, [notice]);

  // Saves a new type, closes the item so its new folder is visible, confirms.
  const saveType = async (category: string, subCategory: string) => {
    if (!selected) return;
    const updated = await onReclassify(selected, category, subCategory);
    setChangingType(false);
    setSelected(null);
    setNotice("Moved to " + bucketFor(updated));
  };
  // Always opens on "By category"; the choice is not remembered (trial P4).
  const [view, setView] = useState<ClosetView>("category");
  const [openBucket, setOpenBucket] = useState<Bucket | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  // Each newly opened item starts without a pending "remove?" question.
  useEffect(() => {
    setConfirmRemove(false);
    setChangingType(false);
  }, [selected]);

  // Opening an item fetches its full-size photo (the grid only loads thumbnails).
  useEffect(() => {
    if (selected) loadPhoto(selected.id);
  }, [selected, loadPhoto]);

  const groups = useMemo(
    () =>
      BUCKETS.map((bucket) => ({
        bucket,
        list: items.filter((i) => bucketOf(i.category, i.sub_category, i.name) === bucket),
      })).filter((g) => g.list.length > 0),
    [items]
  );
  const openGroup = openBucket ? groups.find((g) => g.bucket === openBucket) || null : null;

  const renderCard = (item: ClosetItem) => <ItemTile key={item.id} item={item} onSelect={setSelected} />;

  // A folder: a small collage of its first items, the bucket name and a count.
  const renderFolder = (g: { bucket: Bucket; list: ClosetItem[] }) => {
    const preview = g.list.slice(0, 4);
    return (
      <button
        key={g.bucket}
        onClick={() => setOpenBucket(g.bucket)}
        className="text-left rounded-2xl overflow-hidden transition-all"
        style={{ background: "white", border: "1px solid var(--warm-grey)" }}
      >
        <div className="grid grid-cols-2 gap-0.5 p-1.5" style={{ background: "var(--faint)" }}>
          {[0, 1, 2, 3].map((n) => {
            const it = preview[n];
            if (!it) {
              return (
                <div key={n} className="rounded-lg" style={{ aspectRatio: "1 / 1", background: "rgba(0,0,0,0.03)" }} />
              );
            }
            const color = it.colors[0] ? COLOR_HEX[it.colors[0]] || "#9CA3AF" : "#9CA3AF";
            return it.imageUrl ? (
              <img
                key={n}
                src={it.imageUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="w-full rounded-lg object-cover"
                style={{ aspectRatio: "1 / 1" }}
              />
            ) : (
              <div
                key={n}
                className="w-full rounded-lg flex items-center justify-center"
                style={{ aspectRatio: "1 / 1", background: color + "22", fontSize: 22 }}
              >
                {emojiFor(it.category, it.sub_category, it.name)}
              </div>
            );
          })}
        </div>
        <div className="p-3">
          <p className="serif text-base" style={{ color: "var(--emerald)" }}>
            {bucketLabel(g.bucket)}
          </p>
          <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
            {g.list.length} {g.list.length === 1 ? "item" : "items"}
          </p>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <ClosetViewToggle value={view} onChange={setView} />
        <span className="text-xs" style={{ color: "var(--mid-grey)" }}>
          {items.length} items
        </span>
      </div>

      {items.length === 0 && (
        <div className="text-center py-12" style={{ color: "var(--mid-grey)" }}>
          <Layers size={28} className="mx-auto mb-2 opacity-30" />
          <p className="text-sm">Your closet is empty so far. Use Add to bring in your first piece.</p>
        </div>
      )}

      {view === "category" && (
        <ClosetFolders items={items} shopsFor={shopsFor} onSelect={setSelected} />
      )}

      {items.length > 0 && view === "all" && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{items.map(renderCard)}</div>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end" onClick={() => setSelected(null)}>
          <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.3)" }} />
          <div
            className="relative w-80 h-full overflow-y-auto p-5 shadow-xl fade-in"
            style={{ background: "var(--parchment)", borderLeft: "1px solid var(--warm-grey)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setSelected(null)}
              className="absolute top-4 right-4 w-7 h-7 rounded-full flex items-center justify-center"
              style={{ background: "var(--faint)" }}
            >
              <X size={14} color="var(--mid-grey)" />
            </button>
            {selected.imageUrl ? (
              <img
                // An accepted web picture is shown instead of the own photo.
                src={selected.webPicture ? selected.imageUrl : photoUrls[selected.id] || selected.imageUrl}
                alt={selected.name}
                referrerPolicy="no-referrer"
                className="w-full rounded-2xl object-cover mb-4"
                style={{ height: 200 }}
              />
            ) : (
              <div
                className="w-full rounded-2xl flex items-center justify-center mb-4"
                style={{ height: 160, background: "var(--faint)", fontSize: 64 }}
              >
                {emojiFor(selected.category, selected.sub_category, selected.name)}
              </div>
            )}
            <h3 className="serif text-xl" style={{ color: "var(--emerald)" }}>
              {selected.name}
            </h3>
            <ItemBrandField
              item={selected}
              canEdit={!saveState[selected.id]}
              onSave={async (brand) => {
                const updated = await onSaveBrand(selected, brand);
                setSelected(updated);
              }}
              onFind={async () => {
                const out = await onFindItem(selected);
                setSelected(out.item);
                return { note: out.note, brandSuggestion: out.brandSuggestion };
              }}
              onDismissSuggestion={async (id) => {
                setSelected(await onRemoveSuggestion(selected, id));
              }}
            />
            <ItemPictureSuggestions
              item={selected}
              canEdit={!saveState[selected.id]}
              onAccept={async (id) => {
                setSelected(await onAcceptPicture(selected, id));
              }}
              onRemove={async (id) => {
                setSelected(await onRemoveSuggestion(selected, id));
              }}
            />
            <div className="space-y-2.5">
              {[
                ["Category", selected.category],
                ["Sub-Category", selected.sub_category + (selected.sub_category_confidence === "low" ? " ⚠" : "")],
                ["Colors", selected.colors.join(", ")],
                ["Pattern", selected.pattern],
                ["Material", selected.material || "—"],
              ].map((pair) => (
                <div
                  key={pair[0] as string}
                  className="flex justify-between pb-2"
                  style={{ borderBottom: "1px solid var(--warm-grey)" }}
                >
                  <span className="text-xs uppercase tracking-wider font-medium" style={{ color: "var(--mid-grey)" }}>
                    {pair[0]}
                  </span>
                  <span className="text-xs" style={{ color: "var(--ink)" }}>
                    {pair[1]}
                  </span>
                </div>
              ))}
              <ItemFitField
                item={selected}
                canEdit={!saveState[selected.id]}
                onSave={async (fit) => {
                  const updated = await onSaveFit(selected, fit);
                  setSelected(updated);
                }}
              />
            </div>
            <ItemSizeSection
              item={selected}
              units={units}
              onUnitsChange={changeUnits}
              canEdit={!saveState[selected.id]}
              onSave={async (size, fit) => {
                const updated = await onSaveSize(selected, size, fit);
                setSelected(updated);
              }}
            />
            <div className="mt-3 flex flex-wrap gap-1">
              {selected.source_signals.map((s) => (
                <span
                  key={s}
                  className="mono text-xs px-2 py-0.5 rounded"
                  style={{ background: "var(--emerald)", color: "rgba(181,175,164,0.9)" }}
                >
                  {s}
                </span>
              ))}
            </div>
            <p className="text-xs mt-3" style={{ color: "var(--mid-grey)" }}>
              Added {new Date(selected.addedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
            </p>
            <div className="mt-4">
              {saveState[selected.id] ? (
                <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
                  You can change the type once this item is saved.
                </p>
              ) : (
                <button
                  onClick={() => setChangingType(true)}
                  className="w-full text-sm py-2.5 rounded-xl"
                  style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--emerald)" }}
                >
                  Change type
                </button>
              )}
            </div>
            <div className="mt-6 pt-4" style={{ borderTop: "1px solid var(--warm-grey)" }}>
              {confirmRemove ? (
                <div className="space-y-2">
                  <p className="text-xs" style={{ color: "var(--ink)" }}>
                    Remove this item from your closet?
                  </p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setConfirmRemove(false)}
                      disabled={removing}
                      className="flex-1 text-xs py-2 rounded-xl"
                      style={{ border: "1px solid var(--warm-grey)", color: "var(--mid-grey)" }}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={async () => {
                        setRemoving(true);
                        const removed = await onRemove(selected);
                        setRemoving(false);
                        if (removed) {
                          setConfirmRemove(false);
                          setSelected(null);
                        }
                      }}
                      disabled={removing}
                      className="flex-1 text-xs py-2 rounded-xl"
                      style={{ background: "#B91C1C", color: "white" }}
                    >
                      {removing ? "Removing…" : "Remove"}
                    </button>
                  </div>
                </div>
              ) : saveState[selected.id] === "saving" ? (
                <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
                  Saving… you can remove this item once it is saved.
                </p>
              ) : (
                <button
                  onClick={() => setConfirmRemove(true)}
                  className="text-xs underline"
                  style={{ color: "#B91C1C" }}
                >
                  Remove from closet
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {selected && changingType && (
        <ChangeTypeSheet
          item={selected}
          options={MANUAL_CATEGORIES}
          icons={CATEGORY_ICONS}
          onSave={saveType}
          onCancel={() => setChangingType(false)}
        />
      )}

      {notice && (
        <div
          role="status"
          className="fixed left-1/2 bottom-6 -translate-x-1/2 px-4 py-2.5 rounded-xl text-sm shadow-lg fade-in"
          style={{ background: "var(--emerald)", color: "white", zIndex: 70 }}
        >
          {notice}
        </div>
      )}
    </div>
  );
}

// ─── Stylist Chat ─────────────────────────────────────────────────────────────

// One outfit option drawn as a board of the user's own pieces. Items the user
// does not own yet appear as dashed "to add" tiles.
function OutfitBoard({ outfit, byId }: { outfit: Outfit; byId: Map<string, ClosetItem> }) {
  const pieces = outfit.itemIds
    .map((id) => byId.get(id))
    .filter((i): i is ClosetItem => Boolean(i))
    .sort(
      (a, b) =>
        BUCKETS.indexOf(bucketOf(a.category, a.sub_category, a.name)) -
        BUCKETS.indexOf(bucketOf(b.category, b.sub_category, b.name))
    );
  if (pieces.length === 0 && outfit.missing.length === 0) return null;
  return (
    <div className="rounded-2xl p-3 fade-in" style={{ background: "white", border: "1px solid var(--warm-grey)" }}>
      <p className="serif text-base" style={{ color: "var(--emerald)" }}>
        {outfit.title}
      </p>
      {outfit.note && (
        <p className="text-xs mt-0.5 mb-2.5" style={{ color: "var(--mid-grey)" }}>
          {outfit.note}
        </p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {pieces.map((item) => {
          const color = item.colors[0] ? COLOR_HEX[item.colors[0]] || "#9CA3AF" : "#9CA3AF";
          return (
            <div key={item.id}>
              {item.imageUrl ? (
                <img
                  src={item.imageUrl}
                  alt={item.name}
                  referrerPolicy="no-referrer"
                  className="w-full rounded-xl object-cover"
                  style={{ aspectRatio: "1 / 1" }}
                />
              ) : (
                <div
                  className="w-full rounded-xl flex items-center justify-center"
                  style={{ aspectRatio: "1 / 1", background: color + "22", fontSize: 34 }}
                >
                  {emojiFor(item.category, item.sub_category, item.name)}
                </div>
              )}
              <p className="text-xs mt-1 truncate" style={{ color: "var(--ink)" }}>
                {item.name}
              </p>
            </div>
          );
        })}
        {outfit.missing.map((label) => (
          <div key={label}>
            <div
              className="w-full rounded-xl flex items-center justify-center text-center px-2"
              style={{
                aspectRatio: "1 / 1",
                border: "1.5px dashed var(--warm-grey)",
                color: "var(--mid-grey)",
                fontSize: 11,
              }}
            >
              {label}
            </div>
            <p className="text-xs mt-1" style={{ color: "var(--mid-grey)" }}>
              To add
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

function StylistChat({ items }: { items: ClosetItem[] }) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i] as [string, ClosetItem])), [items]);
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string; outfits?: Outfit[] }[]>([
    {
      role: "assistant",
      content:
        items.length === 0
          ? "Good to meet you. Your closet is empty so far — add a few pieces and I'll start styling with them. What are you dressing for?"
          : "Good to meet you. I've looked through your " +
            items.length +
            " pieces — you've got a strong neutral foundation to work with. What are you dressing for?",
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const send = async () => {
    if (!input.trim() || loading) return;
    const userMsg = input.trim();
    setInput("");
    const newMessages = messages.concat([{ role: "user" as const, content: userMsg }]);
    setMessages(newMessages);
    setLoading(true);

    try {
      const res = await authFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: newMessages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      const reply: string = res.ok
        ? data.message
        : data.error || "I'm having trouble connecting — try again in a moment.";
      const outfits: Outfit[] = res.ok && Array.isArray(data.outfits) ? data.outfits : [];
      if (outfits.length > 0) track("recommendation_opened", { outfits: outfits.length });
      setMessages((prev) =>
        prev.concat([{ role: "assistant", content: reply || "Here are a few ideas.", outfits }])
      );
    } catch {
      setMessages((prev) =>
        prev.concat([{ role: "assistant", content: "I'm having trouble connecting — try again in a moment." }])
      );
    }
    setLoading(false);
    setTimeout(() => {
      if (endRef.current) endRef.current.scrollIntoView({ behavior: "smooth" });
    }, 100);
  };

  return (
    <div className="flex flex-col" style={{ height: "calc(100vh - 200px)", minHeight: 400 }}>
      <div className="flex-1 overflow-y-auto space-y-3 pb-4">
        {messages.map((m, i) => (
          <div key={i} className="space-y-2.5">
          <div className={"flex " + (m.role === "user" ? "justify-end" : "gap-2.5") + " fade-in"}>
            {m.role === "assistant" && (
              <div
                className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center"
                style={{ background: "var(--emerald)" }}
              >
                <span className="text-xs">✦</span>
              </div>
            )}
            <div
              className="max-w-xs px-4 py-3 rounded-2xl text-sm leading-relaxed"
              style={
                m.role === "user"
                  ? { background: "var(--emerald)", color: "#F7F4EE", borderRadius: "18px 18px 4px 18px" }
                  : {
                      background: "white",
                      border: "1px solid var(--warm-grey)",
                      color: "var(--ink)",
                      borderRadius: "18px 18px 18px 4px",
                    }
              }
            >
              {m.content}
            </div>
          </div>
          {m.outfits && m.outfits.length > 0 && (
            <div className="pl-10 space-y-2.5">
              {m.outfits.map((o, k) => (
                <OutfitBoard key={k} outfit={o} byId={byId} />
              ))}
            </div>
          )}
          </div>
        ))}
        {loading && (
          <div className="flex gap-2.5 fade-in">
            <div
              className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center gap-0.5"
              style={{ background: "var(--emerald)" }}
            >
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="wave-bar" style={{ animationDelay: i * 0.1 + "s", height: 12 }} />
              ))}
            </div>
            <div className="px-4 py-3 rounded-2xl flex items-center gap-1" style={{ background: "white", border: "1px solid var(--warm-grey)" }}>
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-1.5 h-1.5 rounded-full pulse-anim"
                  style={{ background: "var(--warm-grey)", animationDelay: i * 0.3 + "s" }}
                />
              ))}
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      <div className="flex gap-2 pt-3" style={{ borderTop: "1px solid var(--warm-grey)" }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send();
          }}
          placeholder="Ask about your wardrobe…"
          className="flex-1 px-4 py-2.5 rounded-full text-sm focus:outline-none"
          style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--ink)" }}
        />
        <button
          onClick={send}
          disabled={loading || !input.trim()}
          className="w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-40"
          style={{ background: "var(--emerald)" }}
        >
          <Send size={14} color="#F7F4EE" />
        </button>
      </div>
    </div>
  );
}

// ─── Admin Logs ───────────────────────────────────────────────────────────────

function AdminLogs({ logs }: { logs: AdminLog[] }) {
  return (
    <div className="rounded-2xl overflow-hidden" style={{ border: "1px solid var(--warm-grey)" }}>
      <div className="px-5 py-3 flex items-center gap-2" style={{ background: "#0F0E0D" }}>
        <div className="w-2 h-2 rounded-full bg-red-500 pulse-anim" />
        <div className="w-2 h-2 rounded-full" style={{ background: "#F59E0B" }} />
        <div className="w-2 h-2 rounded-full" style={{ background: "#10B981" }} />
        <span className="mono text-xs ml-2" style={{ color: "#3D7A5F" }}>
          admin.engine.log
        </span>
      </div>
      <div className="p-5 space-y-4 min-h-32" style={{ background: "#111" }}>
        {logs.length === 0 ? (
          <p className="mono text-xs" style={{ color: "#2A4F3E" }}>
            // No exceptions logged. Start adding items.
          </p>
        ) : (
          logs.map((log) => (
            <div key={log.id} className="mono text-xs space-y-1 fade-in">
              <p style={{ color: "#4A7A6A" }}>[{new Date(log.ts).toLocaleString()}]</p>
              <p style={{ color: "#B8956A" }}>METHOD: {log.method.toUpperCase()}</p>
              <p className="text-red-400">EXCEPTION: {log.exception}</p>
              <p style={{ color: "#9CA3AF" }}>DETAIL: {log.detail}</p>
              <div style={{ borderTop: "1px solid #222" }} className="pt-2 mt-2" />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ─── Analytics ────────────────────────────────────────────────────────────────

function Analytics({ items, logs }: { items: ClosetItem[]; logs: AdminLog[] }) {
  const total = items.length + logs.length;
  const rate = total > 0 ? Math.round((items.length / total) * 100) : 100;
  const src: Record<string, number> = {};
  items.forEach((i) => {
    const s = i.source_signals[0] || "manual";
    src[s] = (src[s] || 0) + 1;
  });
  const SRC_LABEL: Record<string, string> = {
    image: "Camera",
    tag_scan: "Tag",
    brand_import: "Brand",
    manual: "Manual",
    visual_search: "Visual",
  };
  const BAR_COLORS = ["var(--emerald)", "var(--emerald-bright)", "var(--gold)", "var(--gold-light)", "var(--mid-grey)"];

  return (
    <div className="space-y-3 mb-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Items", val: items.length },
          { label: "Success", val: rate + "%" },
          { label: "Failures", val: logs.length },
          { label: "Channels", val: Object.keys(src).length },
        ].map((s) => (
          <div key={s.label} className="bg-white rounded-2xl p-3" style={{ border: "1px solid var(--warm-grey)" }}>
            <p className="text-xs uppercase tracking-widest font-medium" style={{ color: "var(--mid-grey)" }}>
              {s.label}
            </p>
            <p className="serif text-2xl mt-0.5" style={{ color: "var(--emerald)" }}>
              {s.val}
            </p>
          </div>
        ))}
      </div>
      {Object.keys(src).length > 0 && (
        <div className="bg-white rounded-2xl p-3" style={{ border: "1px solid var(--warm-grey)" }}>
          <p className="text-xs uppercase tracking-widest font-medium mb-2" style={{ color: "var(--mid-grey)" }}>
            Source Mix
          </p>
          <div className="flex gap-0.5 h-1.5 rounded-full overflow-hidden mb-2" style={{ background: "var(--faint)" }}>
            {Object.entries(src).map((entry, i) => (
              <div
                key={entry[0]}
                style={{ width: (entry[1] / items.length) * 100 + "%", background: BAR_COLORS[i % BAR_COLORS.length] }}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            {Object.entries(src).map((entry, i) => (
              <div key={entry[0]} className="flex items-center gap-1.5 text-xs">
                <div className="w-2 h-2 rounded-full" style={{ background: BAR_COLORS[i % BAR_COLORS.length] }} />
                <span style={{ color: "var(--ink)" }}>{SRC_LABEL[entry[0]] || entry[0]}</span>
                <span style={{ color: "var(--mid-grey)" }}>({entry[1]})</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Root App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [user, setUser] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  // What the signed-in person should see before the closet: deletion screen,
  // consent, intro questions, or the app itself.
  const [gate, setGate] = useState<"loading" | "deleting" | "consent" | "onboarding" | "ready" | "error">("loading");
  const [account, setAccount] = useState<AccountStatus | null>(null);
  const [prof, setProf] = useState<ProfileResponse | null>(null);
  const [editingAnswers, setEditingAnswers] = useState(false);
  // Set when Settings opens one intro screen on its own (e.g. height & measurements).
  const [editStep, setEditStep] = useState<OnboardingStep | undefined>(undefined);
  // Opened from a password-reset email: ask for the new password first.
  const [recovering, setRecovering] = useState(OPENED_FROM_RECOVERY_LINK);
  const [items, setItems] = useState<ClosetItem[]>([]);
  const [logs, setLogs] = useState<AdminLog[]>([]);
  const [tab, setTab] = useState<Tab>("closet");
  const [channel, setChannel] = useState<Channel>("A");
  const [authReady, setAuthReady] = useState(false);
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<Record<string, "saving" | "failed">>({});
  const [closetError, setClosetError] = useState("");
  const pendingRef = useRef<Map<string, { item: ClosetItem; meta: AddMeta }>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const saveFailLogRef = useRef<Map<string, string>>(new Map());
  const photoInFlightRef = useRef<Set<string>>(new Set());
  const loadPhoto = useCallback((id: string) => {
    if (photoInFlightRef.current.has(id)) return;
    photoInFlightRef.current.add(id);
    getPhotoUrl(id)
      .then((url) => {
        if (url) setPhotoUrls((prev) => ({ ...prev, [id]: url }));
      })
      .catch(() => {})
      .finally(() => {
        photoInFlightRef.current.delete(id);
      });
  }, []);

  // The signed-in user comes from Supabase. When the session ends (sign-out or
  // an expired login), clear everything held in memory so the next person who
  // signs in on this browser never sees the previous user's closet.
  useEffect(() => {
    const displayName = (email?: string | null) =>
      email ? email.split("@")[0] : null;

    supabase.auth.getSession().then(({ data }) => {
      setUser(displayName(data.session?.user.email));
      setUserId(data.session?.user.id ?? null);
      setAuthReady(true);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      setUser(displayName(session?.user.email));
      setUserId(session?.user.id ?? null);
      if (!session) {
        setRecovering(false);
        resetTracking();
        setGate("loading");
        setAccount(null);
        setProf(null);
        setEditingAnswers(false);
        setItems([]);
        setPhotoUrls({});
        setSaveState({});
        setClosetError("");
        pendingRef.current.clear();
        inFlightRef.current.clear();
        saveFailLogRef.current.clear();
        setLogs([]);
        setTab("closet");
        setChannel("A");
      }
    });

    return () => sub.subscription.unsubscribe();
  }, []);

  // Decide which screen a signed-in person sees first. The account route is
  // the one route a locked (deleting) account can still use, so it goes first.
  const loadGate = useCallback(async () => {
    try {
      const acc = await getAccount();
      setAccount(acc);
      if (acc.deletionRequestedAt) {
        setGate("deleting");
        return;
      }
      if (!acc.aiConsent) {
        setGate("consent");
        return;
      }
      const p = await getProfile();
      setProf(p);
      setGate(p.profile?.onboarding_completed_at ? "ready" : "onboarding");
    } catch {
      setGate("error");
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    identify(userId);
    track("session_start");
    setGate("loading");
    void loadGate();
  }, [userId, loadGate]);

  // Any route answering "account_deleting" sends the person to that screen.
  useEffect(() => {
    const onDeleting = () => void loadGate();
    window.addEventListener(ACCOUNT_DELETING_EVENT, onDeleting);
    return () => window.removeEventListener(ACCOUNT_DELETING_EVENT, onDeleting);
  }, [loadGate]);

  // Load the saved closet from the server once the person is through the gate.
  useEffect(() => {
    if (!user || gate !== "ready") return;
    let cancelled = false;
    setClosetError("");
    loadCloset()
      .then(({ items: loaded }) => {
        if (cancelled) return;
        const loadedIds = new Set(loaded.map((i) => i.id));
        setItems((prev) => [
          ...prev.filter((i) => pendingRef.current.has(i.id) && !loadedIds.has(i.id)),
          ...loaded,
        ]);
      })
      .catch(() => {
        if (!cancelled) setClosetError("Couldn't load your saved closet. Please refresh the page.");
      });
    return () => {
      cancelled = true;
    };
  }, [user, gate]);

  // Ask before closing the tab while an item is still being saved.
  useEffect(() => {
    if (Object.keys(saveState).length === 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState]);

  // Saves one item to the server. Failed saves stay in memory with a Retry
  // button, so the user never silently loses work.
  const persist = async (item: ClosetItem, meta: AddMeta) => {
    if (inFlightRef.current.has(item.id)) return; // already being saved
    inFlightRef.current.add(item.id);
    pendingRef.current.set(item.id, { item, meta });
    setSaveState((prev) => ({ ...prev, [item.id]: "saving" }));
    try {
      await saveItem(item, meta);
      track("item_saved", { channel: item.source_signals[0] || "manual" });
      pendingRef.current.delete(item.id);
      setSaveState((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      // The item is saved now, so its failure entry (if any) no longer counts.
      const failLogId = saveFailLogRef.current.get(item.id);
      if (failLogId) {
        saveFailLogRef.current.delete(item.id);
        setLogs((prev) => prev.filter((l) => l.id !== failLogId));
      }
    } catch (err: any) {
      setSaveState((prev) => ({ ...prev, [item.id]: "failed" }));
      // One entry per item, however many times a retry fails.
      if (!saveFailLogRef.current.has(item.id)) {
        const failLogId = addLog("save_item", "SAVE_FAILED", String(err?.message || "Save failed"));
        saveFailLogRef.current.set(item.id, failLogId);
      }
    } finally {
      inFlightRef.current.delete(item.id);
    }
  };

  const retryUnsaved = () => {
    pendingRef.current.forEach(({ item, meta }) => {
      void persist(item, meta);
    });
  };

  // Removes an item. A saved item is soft-deleted on the server first; an item
  // that never saved is simply discarded. Returns whether the item is gone.
  const removeItem = async (item: ClosetItem): Promise<boolean> => {
    const unsaved = pendingRef.current.has(item.id);
    if (unsaved && inFlightRef.current.has(item.id)) return false; // still saving
    if (!unsaved) {
      try {
        await deleteItem(item.id);
      } catch {
        setClosetError("Couldn't remove the item. Please try again.");
        setTimeout(() => setClosetError(""), 6000);
        return false;
      }
    }
    pendingRef.current.delete(item.id);
    setSaveState((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    const failLogId = saveFailLogRef.current.get(item.id);
    if (failLogId) {
      saveFailLogRef.current.delete(item.id);
      setLogs((prev) => prev.filter((l) => l.id !== failLogId));
    }
    setItems((prev) => prev.filter((i) => i.id !== item.id));
    return true;
  };

  // Changes a saved item's category and type, then updates it in place so it
  // moves to its new folder without a reload. Throws on failure.
  const changeItemType = async (
    item: ClosetItem,
    category: string,
    subCategory: string
  ): Promise<ClosetItem> => {
    const saved = await reclassifyItem(item.id, category, subCategory);
    const updated: ClosetItem = {
      ...item,
      category: saved.category,
      sub_category: saved.sub_category,
      sub_category_confidence: "high",
    };
    setItems((prev) =>
      prev.map((i) =>
        i.id === item.id
          ? { ...i, category: saved.category, sub_category: saved.sub_category, sub_category_confidence: "high" }
          : i
      )
    );
    track("item_reclassified", {
      from_category: (item.category || "").slice(0, 40),
      from_type: (item.sub_category || "").slice(0, 60),
      to_category: saved.category,
      to_type: saved.sub_category,
    });
    return updated;
  };

  // Saves the person's size correction and updates the item in the closet.
  const changeItemSize = async (
    item: ClosetItem,
    size: { printed: string | null; system: string | null },
    fit: FitCm
  ): Promise<ClosetItem> => {
    const saved = await updateItemSize(item.id, size, fit);
    const updated: ClosetItem = { ...item, ...saved };
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, ...saved } : i)));
    return updated;
  };

  // Saves the person's brand (brand_source 'user' on the server). No lookup.
  const changeItemFit = async (item: ClosetItem, fit: string): Promise<ClosetItem> => {
    const stored = await updateItemFit(item.id, fit);
    const updated: ClosetItem = { ...item, fit: stored };
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, fit: stored } : i)));
    return updated;
  };

  const changeItemBrand = async (item: ClosetItem, brand: string): Promise<ClosetItem> => {
    const stored = await updateItemBrand(item.id, brand);
    const updated: ClosetItem = { ...item, brand: stored };
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, brand: stored } : i)));
    return updated;
  };

  // "Find this item": runs the lookup only on the person's tap. Brand or type
  // the server filled from a matched page is copied into the closet.
  const findItem = async (item: ClosetItem): Promise<{ item: ClosetItem; note: string; brandSuggestion: string }> => {
    const out = await findThisItem(item.id);
    const c = out.changes as { brand?: string; category?: string; subcategory?: string | null };
    const patch: Partial<ClosetItem> = {};
    if (typeof c.brand === "string") patch.brand = c.brand;
    if (typeof c.category === "string") patch.category = c.category;
    if (c.subcategory !== undefined) patch.sub_category = c.subcategory || "";
    const updated: ClosetItem = { ...item, ...patch };
    if (Object.keys(patch).length) {
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, ...patch } : i)));
    }
    const note =
      out.state === "found"
        ? "Found a matching product."
        : out.state === "searching"
        ? "Still searching. Try again in a moment."
        : "No matching product found.";
    return { item: updated, note, brandSuggestion: out.brandSuggestion };
  };

  // Uses a suggested web picture as the item's picture (the database checks
  // the item is this user's and web pictures are on). A picture accepted
  // before goes back to the suggestions.
  const acceptPicture = async (item: ClosetItem, suggestionId: string): Promise<ClosetItem> => {
    await acceptPictureSuggestion(suggestionId);
    const s = (item.suggestions || []).find((x) => x.id === suggestionId);
    if (!s || s.kind !== "picture") return item;
    const rest = (item.suggestions || []).filter((x) => x.id !== suggestionId);
    const prev = item.webPicture;
    const back = prev
      ? [{ id: prev.suggestion_id, kind: "picture" as const, image_url: prev.image_url, source_url: prev.source_url, site: prev.site, level: prev.level }]
      : [];
    const updated: ClosetItem = {
      ...item,
      webPicture: { suggestion_id: s.id, image_url: s.image_url, source_url: s.source_url, site: s.site, level: s.level },
      imageUrl: s.image_url,
      suggestions: [...back, ...rest],
    };
    setItems((p) => p.map((i) => (i.id === item.id ? updated : i)));
    return updated;
  };

  // Removes a suggestion: a suggested picture or brand, or the item's
  // current web picture (the item goes back to its own photo or icon).
  const dismissSuggestion = async (item: ClosetItem, suggestionId: string): Promise<ClosetItem> => {
    await removeSuggestion(suggestionId);
    const updated: ClosetItem =
      item.webPicture && item.webPicture.suggestion_id === suggestionId
        ? { ...item, webPicture: null, imageUrl: item.ownImageUrl }
        : { ...item, suggestions: (item.suggestions || []).filter((x) => x.id !== suggestionId) };
    setItems((p) => p.map((i) => (i.id === item.id ? updated : i)));
    return updated;
  };

  const addItem = (partial: Partial<ClosetItem>, imageUrl?: string, meta?: AddMeta) => {
    // Never invent a category: the add flows must supply one from the taxonomy.
    const category = canonicalCategory(partial.category);
    if (!category) {
      addLog("add_item", "MISSING_CATEGORY", "addItem called without a valid category: " + JSON.stringify(partial.category ?? null));
      return;
    }
    const item: ClosetItem = {
      id: newItemId(),
      name: partial.name || "Item",
      category: category,
      sub_category: partial.sub_category || "",
      sub_category_confidence: partial.sub_category_confidence || "high",
      colors: partial.colors || ["Black"],
      pattern: partial.pattern || "Solid",
      fit: partial.fit !== undefined ? partial.fit : null,
      // One spelling for "no brand" (any case of "unknown", or empty).
      brand: realBrand(partial.brand) || "Unknown",
      material: partial.material || "",
      source_signals: partial.source_signals || ["manual"],
      badge: partial.badge || "Manually Cataloged",
      imageUrl: imageUrl,
      addedAt: new Date().toISOString(),
      // Only Tag Scan reads a size today; Camera and Manual items have none
      // until the person adds one on the item card.
      size: partial.size ?? null,
      size_system: partial.size_system ?? null,
      size_equivalents: partial.size_equivalents ?? null,
      size_evidence: partial.size_evidence ?? null,
      size_source: partial.size_source ?? null,
      body_code_raw: partial.body_code_raw ?? null,
      fit_height_cm: partial.fit_height_cm ?? null,
      fit_chest_cm: partial.fit_chest_cm ?? null,
      fit_waist_cm: partial.fit_waist_cm ?? null,
      fit_hip_cm: partial.fit_hip_cm ?? null,
      fit_source: partial.fit_source ?? null,
      category_source: partial.category_source ?? null,
      style_code: partial.style_code ?? null,
      color_code: partial.color_code ?? null,
      barcode: partial.barcode ?? null,
      brand_source: partial.brand_source ?? null,
    };
    setItems((prev) => [item, ...prev]);
    void persist(item, meta || {});
  };

  const addLog = (method: string, exception: string, detail: string): string => {
    const logId = genLogId();
    setLogs((prev) =>
      [
        {
          id: logId,
          ts: new Date().toISOString(),
          method: method,
          exception: exception,
          detail: detail,
        },
      ].concat(prev)
    );
    return logId;
  };

  if (!authReady) {
    return <div className="min-h-screen" style={{ background: "#1A3028" }} />;
  }
  if (!user) return <LoginScreen />;

  if (recovering) {
    return (
      <SetNewPassword
        onDone={() => {
          track("password_changed", { via: "reset_link" });
          setRecovering(false);
        }}
      />
    );
  }

  const signOut = () => void supabase.auth.signOut();

  if (gate === "loading") {
    return <div className="min-h-screen" style={{ background: "var(--parchment)" }} />;
  }
  if (gate === "error") {
    return (
      <Page>
        <Title sub="Check your connection and try again.">Couldn't load your account</Title>
        <Primary onClick={() => { setGate("loading"); void loadGate(); }}>Try again</Primary>
        <Secondary onClick={signOut}>Sign out</Secondary>
      </Page>
    );
  }
  if (gate === "deleting") {
    return (
      <DeletionPending
        deleteOn={account?.deleteOn ?? null}
        onCancelled={() => { setGate("loading"); void loadGate(); }}
        onSignOut={signOut}
      />
    );
  }
  if (gate === "consent") {
    return <ConsentScreen onDone={() => { setGate("loading"); void loadGate(); }} onSignOut={signOut} />;
  }
  if (gate === "onboarding" || editingAnswers) {
    return (
      <Onboarding
        initial={prof?.profile ?? null}
        initialMeasurements={prof?.measurements ?? null}
        initialBodyConsent={prof?.bodyConsent === true}
        editing={editingAnswers}
        startStep={editingAnswers ? editStep : undefined}
        onCancel={editingAnswers ? () => setEditingAnswers(false) : undefined}
        onDone={() => {
          setEditingAnswers(false);
          setGate("loading");
          void loadGate();
        }}
      />
    );
  }

  const isAdmin = prof?.isAdmin === true;
  const greetingName = prof?.profile?.first_name || user;

  const CHANNELS_CONFIG = [
    { id: "A" as Channel, label: "Camera", sub: "AI Vision QC", Icon: Camera },
    { id: "B" as Channel, label: "Tag Scan", sub: "Label intelligence", Icon: Tag },
    { id: "C" as Channel, label: "Brand Import", sub: "Guided redirect", Icon: ShoppingBag },
    { id: "D" as Channel, label: "Manual", sub: "Category picker", Icon: PenLine },
  ];

  // The Logs tab is for the admin only (server-managed flag).
  const NAV = [
    { id: "closet" as Tab, label: "Closet", Icon: Grid3X3 },
    { id: "add" as Tab, label: "Add Item", Icon: Plus },
    { id: "stylist" as Tab, label: "Stylist", Icon: MessageCircle },
    ...(isAdmin
      ? [
          { id: "logs" as Tab, label: "Logs", Icon: Terminal },
          { id: "requests" as Tab, label: "Requests", Icon: Users },
        ]
      : []),
    { id: "settings" as Tab, label: "Settings", Icon: SettingsIcon },
  ];

  const PAGE: Record<Tab, { h: string; sub: string }> = {
    closet: { h: "Your Wardrobe", sub: items.length + " pieces cataloged" },
    add: { h: "Add an Item", sub: "Choose ingestion channel" },
    stylist: { h: "AI Stylist", sub: "Wardrobe intelligence" },
    logs: { h: "Admin Logs", sub: logs.length + " exception" + (logs.length !== 1 ? "s" : "") },
    settings: { h: "Settings", sub: "Your account and answers" },
    requests: { h: "Access requests", sub: "Waiting list — admin only" },
  };

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "var(--parchment)" }}>
      <header
        className="sticky top-0 z-40"
        style={{
          background: "rgba(247,244,238,0.96)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid var(--warm-grey)",
        }}
      >
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center" style={{ background: "var(--emerald)" }}>
              <Shirt size={15} color="#B8956A" />
            </div>
            <div>
              <span className="serif text-base" style={{ color: "var(--ink)" }}>
                Digital Closet
              </span>
              <span className="text-xs ml-2" style={{ color: "var(--mid-grey)" }}>
                — {greetingName}
              </span>
            </div>
          </div>
          <nav className="flex items-center gap-1">
            {NAV.map((n) => (
              <button
                key={n.id}
                onClick={() => setTab(n.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs transition-all"
                style={tab === n.id ? { background: "var(--emerald)", color: "#F7F4EE" } : { color: "var(--mid-grey)" }}
              >
                <n.Icon size={12} />
                <span className="hidden sm:inline">{n.label}</span>
              </button>
            ))}
            <button
              onClick={() => supabase.auth.signOut()}
              title="Sign out"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs transition-all"
              style={{ color: "var(--mid-grey)" }}
            >
              <LogOut size={12} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </nav>
        </div>
      </header>

      {(closetError || Object.keys(saveState).length > 0) && (
        <div className="max-w-2xl w-full mx-auto px-4 pt-3">
          <div
            className="rounded-xl px-4 py-3 text-xs flex items-center justify-between gap-3"
            style={{ background: "#FDF3E3", border: "1px solid #E8CFA0", color: "#6B4E16" }}
          >
            <span>
              {closetError ||
                (Object.values(saveState).includes("failed")
                  ? "Some items are not saved yet — check your connection."
                  : "Saving…")}
            </span>
            {!closetError && Object.values(saveState).includes("failed") && (
              <button onClick={retryUnsaved} className="underline font-medium">
                Retry
              </button>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-6 pb-8">
        <div className="mb-5">
          <h2 className="serif text-2xl" style={{ color: "var(--emerald)" }}>
            {PAGE[tab].h}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: "var(--mid-grey)" }}>
            {PAGE[tab].sub}
          </p>
        </div>

        {tab === "closet" && (
          <>
            {account && <InviteCard invites={account.invites} />}
            {isAdmin && <Analytics items={items} logs={logs} />}
            <ClosetGrid
              items={items}
              photoUrls={photoUrls}
              loadPhoto={loadPhoto}
              saveState={saveState}
              onRemove={removeItem}
              onReclassify={changeItemType}
              onSaveSize={changeItemSize}
              onSaveBrand={changeItemBrand}
              onSaveFit={changeItemFit}
              onFindItem={findItem}
              onAcceptPicture={acceptPicture}
              onRemoveSuggestion={dismissSuggestion}
              shopsFor={prof?.profile?.shops_for ?? null}
              defaultUnits={prof?.measurements?.units}
            />
          </>
        )}

        {tab === "add" && (
          <div className="space-y-4">
            <div className="grid grid-cols-4 gap-2">
              {CHANNELS_CONFIG.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setChannel(c.id)}
                  className="flex flex-col items-center gap-1.5 py-3 px-1 rounded-2xl border transition-all"
                  style={
                    channel === c.id
                      ? { background: "var(--emerald)", borderColor: "var(--emerald)", color: "#F7F4EE" }
                      : { background: "white", borderColor: "var(--warm-grey)", color: "var(--mid-grey)" }
                  }
                >
                  <c.Icon size={15} />
                  <span className="text-xs font-medium leading-none">{c.label}</span>
                  <span className="text-xs leading-none opacity-60">{c.sub}</span>
                </button>
              ))}
            </div>
            <div className="bg-white rounded-2xl p-4" style={{ border: "1px solid var(--warm-grey)" }}>
              {channel === "A" && <ChannelA onAddItem={addItem} onLog={addLog} />}
              {channel === "B" && (
                <ChannelB
                  onAddItem={addItem}
                  onLog={addLog}
                  onUseCamera={() => setChannel("A")}
                  defaultUnits={prof?.measurements?.units}
                />
              )}
              {channel === "C" && <ChannelC onLog={addLog} />}
              {channel === "D" && <ChannelD onAddItem={addItem} />}
            </div>
          </div>
        )}

        {tab === "stylist" && <StylistChat items={items} />}
        {tab === "logs" && isAdmin && <AdminLogs logs={logs} />}
        {tab === "requests" && isAdmin && <AccessRequests />}
        {tab === "settings" && account && (
          <Settings
            account={account}
            profile={prof?.profile ?? null}
            measurements={prof?.measurements ?? null}
            bodyConsent={prof?.bodyConsent === true}
            onMeasurementsDeleted={() => void loadGate()}
            onEditAnswers={(step) => {
              setEditStep(step);
              setEditingAnswers(true);
            }}
            onConsentWithdrawn={() => { setGate("loading"); void loadGate(); }}
            onDeletionRequested={() => void supabase.auth.signOut()}
            onSignOut={signOut}
          />
        )}
      </main>

      <nav
        className="sm:hidden fixed bottom-0 left-0 right-0 z-40 px-2 py-2"
        style={{
          background: "rgba(247,244,238,0.97)",
          backdropFilter: "blur(12px)",
          borderTop: "1px solid var(--warm-grey)",
        }}
      >
        <div className="grid gap-1" style={{ gridTemplateColumns: "repeat(" + NAV.length + ", minmax(0, 1fr))" }}>
          {NAV.map((n) => (
            <button
              key={n.id}
              onClick={() => setTab(n.id)}
              className="flex flex-col items-center gap-1 py-2 rounded-xl transition-all"
              style={tab === n.id ? { background: "var(--emerald)", color: "#F7F4EE" } : { color: "var(--mid-grey)" }}
            >
              <n.Icon size={16} />
              <span className="text-xs leading-none font-medium">{n.label}</span>
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
