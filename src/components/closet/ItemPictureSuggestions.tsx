import { useEffect, useState } from "react";
import type { ClosetItem, WebPicture } from "../../types";

// Picture part of the item panel (feat/photo-link, Sharon 2026-12-15).
//   * The lookup runs on its own after a Tag Scan save; its state is shown.
//   * A picture it found is a suggestion with its source: "Use as picture"
//     or "Remove". Only exact, other-colour (labelled as such) and same-model
//     matches are offered; "similar" never is.
//   * Pictures are links to the source site, loaded without a referrer, and
//     appear only while web pictures are on (the server leaves them out).

const LEVEL_LABEL: Record<WebPicture["level"], string> = {
  exact: "Exact match",
  other_colour: "Same item, other colour",
  same_model: "Same model",
};

function Source({ site, url }: { site: string; url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: "var(--emerald)" }}>
      {site || "source"}
    </a>
  );
}

export function ItemPictureSuggestions({
  item,
  canEdit,
  onAccept,
  onRemove,
}: {
  item: ClosetItem;
  canEdit: boolean;
  onAccept: (suggestionId: string) => Promise<void>;
  onRemove: (suggestionId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setBusy("");
    setError("");
  }, [item.id]);

  const pictures = (item.suggestions || []).filter((s) => s.kind === "picture") as (Omit<WebPicture, "suggestion_id"> & {
    id: string;
  })[];
  const status = item.review_status || "";

  const run = async (id: string, fn: (id: string) => Promise<void>) => {
    setBusy(id);
    setError("");
    try {
      await fn(id);
    } catch (e: any) {
      setError(e?.message || "Something went wrong. Please try again.");
    } finally {
      setBusy("");
    }
  };

  if (!item.webPicture && pictures.length === 0 && status !== "searching" && status !== "deferred") return null;

  return (
    <div className="mb-4 space-y-2">
      {status === "searching" && !item.webPicture && (
        <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
          Looking for a picture of this item…
        </p>
      )}
      {status === "deferred" && (
        <p className="text-xs" style={{ color: "var(--mid-grey)" }}>
          Today's lookup limit is reached. This item will be looked up automatically tomorrow.
        </p>
      )}

      {item.webPicture && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs" style={{ color: "var(--ink)" }}>
            Picture from <Source site={item.webPicture.site} url={item.webPicture.source_url} /> ·{" "}
            {LEVEL_LABEL[item.webPicture.level] || item.webPicture.level}
          </span>
          {canEdit && (
            <button
              onClick={() => run(item.webPicture!.suggestion_id, onRemove)}
              disabled={!!busy}
              className="text-xs"
              style={{ color: "var(--mid-grey)", opacity: busy ? 0.4 : 1 }}
            >
              {busy === item.webPicture.suggestion_id ? "Removing…" : "Remove picture"}
            </button>
          )}
        </div>
      )}

      {pictures.map((p) => (
        <div
          key={p.id}
          className="flex gap-2 rounded-xl p-2"
          style={{ background: "white", border: "1px solid var(--warm-grey)" }}
        >
          <img
            src={p.image_url}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            className="rounded-lg object-cover"
            style={{ width: 64, height: 80, background: "var(--faint)" }}
          />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium" style={{ color: "var(--ink)" }}>
              {LEVEL_LABEL[p.level] || p.level}
            </p>
            <p className="text-xs truncate" style={{ color: "var(--mid-grey)" }}>
              Found on <Source site={p.site} url={p.source_url} />
            </p>
            {canEdit && (
              <div className="flex items-center gap-2 mt-1.5">
                <button
                  onClick={() => run(p.id, onAccept)}
                  disabled={!!busy}
                  className="text-xs px-2.5 py-1 rounded-lg"
                  style={{ background: "var(--emerald)", color: "#F7F4EE", opacity: busy ? 0.4 : 1 }}
                >
                  {busy === p.id ? "Saving…" : "Use as picture"}
                </button>
                <button
                  onClick={() => run(p.id, onRemove)}
                  disabled={!!busy}
                  className="text-xs"
                  style={{ color: "var(--mid-grey)" }}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        </div>
      ))}

      {error && (
        <p className="text-xs" style={{ color: "var(--error-ink)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
