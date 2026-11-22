// Shared by the Pages Functions under functions/api/.

export const NOTION_VERSION = "2025-09-03";
export const NOTION_TIMEOUT_MS = 10000;
export const NO_STORE = "private, no-store";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function json(body, status, cacheControl, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

export function unauthorized() {
  return json({ error: "ログインが必要です" }, 401, NO_STORE);
}

// Local `wrangler pages dev` has no Access in front of it. The bypass needs an
// explicit flag and a loopback hostname, so a deployed site cannot use it.
export function localBypass(request, env) {
  if (env?.HONDANA_LOCAL_DEV_NO_ACCESS !== "1") return false;
  try {
    return LOCAL_HOSTS.has(new URL(request.url).hostname);
  } catch {
    return false;
  }
}

// A short code from a Notion error body, safe to log.
export async function notionErrorCode(response) {
  const body = await response.json().catch(() => null);
  return typeof body?.code === "string" ? body.code.replace(/[^a-z_]/gi, "").slice(0, 40) || "unknown" : "unknown";
}

export function errorName(error) {
  const name = error && typeof error.name === "string" ? error.name : "Error";
  return name.replace(/[^a-z_]/gi, "").slice(0, 40) || "Error";
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// The key carries the request origin and a hash of the data source id, so
// production and preview deployments never share an entry.
export async function notionCacheKey(requestUrl, dataSourceId) {
  const origin = new URL(requestUrl).origin;
  const hash = await sha256Hex(String(dataSourceId));
  return `${origin}/__hondana-cache/notion-books/${hash}`;
}
