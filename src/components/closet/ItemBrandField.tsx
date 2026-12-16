import { useEffect, useState } from "react";
import type { ClosetItem } from "../../types";
import { realBrand } from "../../lib/brand";

// Brand line of the item panel. No brand ("Unknown"): an "Add brand" field.
// With a brand: the brand and an "Edit" link. Saving never starts a lookup;
// "Find this item" (only when the item has a style code or barcode) is a
// separate button the person taps.
export function ItemBrandField({
  item,
  canEdit,
  onSave,
  onFind,
  onDismissSuggestion,
}: {
  item: ClosetItem;
  canEdit: boolean;
  onSave: (brand: string) => Promise<void>;
  onFind?: () => Promise<{ note: string; brandSuggestion: string }>;
  // "No" on a brand the automatic lookup found (stored as a suggestion).
  onDismissSuggestion?: (suggestionId: string) => Promise<void>;
}) {
  const brand = realBrand(item.brand);
  const [editing, setEditing] = useState(!brand);
  const [value, setValue] = useState(brand);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [finding, setFinding] = useState(false);
  const [findNote, setFindNote] = useState("");
  // Brand from a matched page for a brand the person set: saved only on tap.
  const [suggestion, setSuggestion] = useState("");
  // Id of the stored suggestion (from the automatic lookup after saving).
  const [suggestionId, setSuggestionId] = useState("");
  const [accepting, setAccepting] = useState(false);
  const pending = (item.suggestions || []).find((s) => s.kind === "brand") as
    | { id: string; kind: "brand"; value: string }
    | undefined;

  // A newly opened item starts from its own brand and any brand the
  // automatic lookup found ("Found: X. Use it?").
  useEffect(() => {
    setEditing(!realBrand(item.brand));
    setValue(realBrand(item.brand));
    setError("");
    setFindNote("");
    setSuggestion(pending ? pending.value : "");
    setSuggestionId(pending ? pending.id : "");
  }, [item.id, item.brand, pending?.id]);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await onSave(value.trim());
      if (value.trim()) setEditing(false);
    } catch (e: any) {
      setError(e?.message || "Couldn't save the brand. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const canFind = !!onFind && !!((item.style_code || "").trim() || (item.barcode || "").trim());

  return (
    <div className="mt-0.5 mb-4 space-y-1.5">
      {editing && canEdit ? (
        <div className="flex items-center gap-2">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Add brand"
            maxLength={80}
            aria-label="Brand"
            className="flex-1 text-xs px-2 py-1.5 rounded-lg"
            style={{ border: "1px solid var(--warm-grey)", background: "white", color: "var(--ink)" }}
          />
          <button
            onClick={save}
            disabled={busy || value.trim() === brand}
            className="text-xs px-3 py-1.5 rounded-lg"
            style={{
              background: "var(--emerald)",
              color: "#F7F4EE",
              opacity: busy || value.trim() === brand ? 0.4 : 1,
            }}
          >
            {busy ? "Saving…" : "Save"}
          </button>
          {brand && (
            <button
              onClick={() => {
                setValue(brand);
                setEditing(false);
              }}
              className="text-xs"
              style={{ color: "var(--mid-grey)" }}
            >
              Cancel
            </button>
          )}
        </div>
      ) : (
        <p className="text-xs flex items-center gap-2" style={{ color: "var(--mid-grey)" }}>
          <span>{brand || "No brand"}</span>
          {canEdit && (
            <button onClick={() => setEditing(true)} className="underline">
              {brand ? "Edit" : "Add brand"}
            </button>
          )}
        </p>
      )}
      {error && (
        <p className="text-xs" style={{ color: "var(--error-ink)" }}>
          {error}
        </p>
      )}
      {canFind && canEdit && (
        <div>
          <button
            onClick={async () => {
              if (!onFind) return;
              setFinding(true);
              setFindNote("");
              setSuggestion("");
              setSuggestionId("");
              try {
                const out = await onFind();
                setFindNote(out.note);
                setSuggestion(out.brandSuggestion);
              } catch (e: any) {
                setFindNote(e?.message || "Couldn't search for this item. Please try again.");
              } finally {
                setFinding(false);
              }
            }}
            disabled={finding}
            className="text-xs px-3 py-1.5 rounded-lg"
            style={{ background: "white", border: "1px solid var(--warm-grey)", color: "var(--emerald)" }}
          >
            {finding ? "Searching…" : "Find this item"}
          </button>
          {findNote && (
            <p className="text-xs mt-1" style={{ color: "var(--mid-grey)" }}>
              {findNote}
            </p>
          )}
          {suggestion && (
            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              <span className="text-xs" style={{ color: "var(--ink)" }}>
                Found: {suggestion}. Use it?
              </span>
              <button
                onClick={async () => {
                  setAccepting(true);
                  setError("");
                  try {
                    await onSave(suggestion);
                    setSuggestion("");
                  } catch (e: any) {
                    setError(e?.message || "Couldn't save the brand. Please try again.");
                  } finally {
                    setAccepting(false);
                  }
                }}
                disabled={accepting}
                className="text-xs px-2.5 py-1 rounded-lg"
                style={{ background: "var(--emerald)", color: "#F7F4EE", opacity: accepting ? 0.4 : 1 }}
              >
                {accepting ? "Saving…" : "Use it"}
              </button>
              <button
                onClick={async () => {
                  const id = suggestionId;
                  setSuggestion("");
                  setSuggestionId("");
                  if (id && onDismissSuggestion) {
                    try {
                      await onDismissSuggestion(id);
                    } catch (e: any) {
                      setError(e?.message || "Couldn't remove the suggestion. Please try again.");
                    }
                  }
                }}
                className="text-xs"
                style={{ color: "var(--mid-grey)" }}
              >
                No
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
