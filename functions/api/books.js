import { verifyAccessRequest } from "../_lib/access.js";
import { mapNotionPage } from "../_lib/notion.js";

const NOTION_VERSION = "2025-09-03";
const NOTION_TIMEOUT_MS = 10000;
const CLIENT_CACHE = "private, max-age=60";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function json(body, status, cacheControl) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function unavailable() {
  return json({ error: "本棚データを取得できませんでした" }, 503, "private, no-store");
}

function unauthorized() {
  return json({ error: "ログインが必要です" }, 401, "private, no-store");
}

async function readSnapshot(env) {
  if (!env?.BOOKSHELF || typeof env.BOOKSHELF.get !== "function") return null;
  try {
    const snapshot = await env.BOOKSHELF.get("snapshot", "json");
    if (!snapshot || !Array.isArray(snapshot.books)) return null;
    return {
      generatedAt: typeof snapshot.generatedAt === "string" ? snapshot.generatedAt : null,
      books: snapshot.books,
    };
  } catch {
    return null;
  }
}

class NotionError extends Error {
  constructor(status, code) {
    super(`Notion query failed status=${status} code=${code}`);
    this.status = status;
    this.code = code;
  }
}

async function queryNotion(token, dataSourceId) {
  const books = [];
  let cursor;
  do {
    const payload = { page_size: 100 };
    if (cursor) payload.start_cursor = cursor;
    const response = await fetch(
      `https://api.notion.com/v1/data_sources/${encodeURIComponent(dataSourceId)}/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Notion-Version": NOTION_VERSION,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const code = typeof body?.code === "string" ? body.code.replace(/[^a-z_]/gi, "").slice(0, 40) : "unknown";
      throw new NotionError(response.status, code);
    }
    const data = await response.json();
    for (const page of data.results || []) {
      books.push(mapNotionPage(page));
    }
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return books;
}

// Log only a status and a short code. Never the token, headers or body.
function logNotionFailure(error) {
  if (error instanceof NotionError) {
    console.error(`notion: query failed status=${error.status} code=${error.code}`);
  } else {
    const name = error && typeof error.name === "string" ? error.name : "Error";
    console.error(`notion: query failed status=none code=${name}`);
  }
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

function snapshotResponse(snapshot) {
  return json(
    { generatedAt: snapshot.generatedAt, source: "snapshot", books: snapshot.books },
    200,
    CLIENT_CACHE,
  );
}

async function notionResponse(request, env, token, dataSourceId) {
  const cache = caches.default;
  const cacheKey = new Request(await notionCacheKey(request.url, dataSourceId), { method: "GET" });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const payload = await cached.json();
      if (payload && Array.isArray(payload.books)) {
        return json(
          { generatedAt: payload.generatedAt, source: "notion", books: payload.books },
          200,
          CLIENT_CACHE,
        );
      }
    }
  } catch {
    // A cache miss or a bad entry falls through to Notion.
  }

  let books;
  try {
    books = await queryNotion(token, dataSourceId);
  } catch (error) {
    logNotionFailure(error);
    const snapshot = await readSnapshot(env);
    return snapshot ? snapshotResponse(snapshot) : unavailable();
  }

  const generatedAt = new Date().toISOString();
  // caches.default will not store a private response, so the stored copy is
  // public for about five minutes under a key no visitor URL can reach.
  // Callers still get a private header.
  const stored = new Response(JSON.stringify({ generatedAt, books }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
  try {
    await cache.put(cacheKey, stored);
  } catch {
    // Returning fresh data matters more than caching it.
  }
  return json({ generatedAt, source: "notion", books }, 200, CLIENT_CACHE);
}

// Local `wrangler pages dev` has no Access in front of it. The bypass needs an
// explicit flag and a loopback hostname, so a deployed site cannot use it.
function localBypass(request, env) {
  if (env?.HONDANA_LOCAL_DEV_NO_ACCESS !== "1") return false;
  try {
    return LOCAL_HOSTS.has(new URL(request.url).hostname);
  } catch {
    return false;
  }
}

export async function onRequestGet(context) {
  const env = context?.env ?? {};
  const request = context?.request;

  if (!localBypass(request, env)) {
    const access = await verifyAccessRequest(request, env);
    if (!access.ok) {
      console.error(`access: rejected reason=${access.reason}`);
      return unauthorized();
    }
  }

  const token = env.NOTION_TOKEN;
  const dataSourceId = env.NOTION_DATA_SOURCE_ID;
  if (token && dataSourceId) {
    return notionResponse(request, env, token, dataSourceId);
  }

  const snapshot = await readSnapshot(env);
  return snapshot ? snapshotResponse(snapshot) : unavailable();
}
