// Picture link check (Brief B section 2 step 7), no Firecrawl cost: the image
// address must answer 200 with an image content type. Only public https
// addresses are fetched (no IP literals, no local names), redirects are
// followed by hand (at most 3) under the same rule, and no body is read.

import { isBlocked } from "./blocked.js";

const MAX_REDIRECTS = 3;

export function fetchableImageUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  if (u.port && u.port !== "443") return false;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return false; // IP literals
  return !isBlocked(raw);
}

export interface LinkCheck {
  ok: boolean;
  status: number;
  contentType: string;
}

async function headOrGet(url: string, method: "HEAD" | "GET", timeoutMs: number): Promise<Response> {
  return fetch(url, {
    method,
    redirect: "manual",
    headers: method === "GET" ? { Range: "bytes=0-0", Accept: "image/*" } : { Accept: "image/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function checkImageLink(url: string, timeoutMs = 4_000): Promise<LinkCheck> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!fetchableImageUrl(current)) return { ok: false, status: 0, contentType: "" };
    let resp: Response;
    try {
      resp = await headOrGet(current, "HEAD", timeoutMs);
      if (resp.status === 405 || resp.status === 403 || resp.status === 501) {
        await resp.body?.cancel();
        resp = await headOrGet(current, "GET", timeoutMs);
      }
    } catch {
      return { ok: false, status: 0, contentType: "" };
    }
    await resp.body?.cancel().catch(() => {});
    if (resp.status >= 300 && resp.status < 400) {
      const next = resp.headers.get("location");
      if (!next) return { ok: false, status: resp.status, contentType: "" };
      current = new URL(next, current).toString();
      continue;
    }
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    // A ranged GET answers 206 with the same content: counts as 200.
    const okStatus = resp.status === 200 || resp.status === 206;
    return { ok: okStatus && contentType.startsWith("image/"), status: resp.status, contentType };
  }
  return { ok: false, status: 310, contentType: "" };
}
