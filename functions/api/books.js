import { verifyAccessRequest } from "../_lib/access.js";
import { mapNotionPage } from "../_lib/notion.js";
import { presentBooks } from "../_lib/present.js";
import {
  NOTION_TIMEOUT_MS,
  NOTION_VERSION,
  NO_STORE,
  json,
  localBypass,
  notionCacheKey,
  notionErrorCode,
  unauthorized,
} from "../_lib/http.js";

export { notionCacheKey };

const CLIENT_CACHE = "private, max-age=60";

function unavailable() {
  return json({ error: "本棚データを取得できませんでした" }, 503, NO_STORE);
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
      throw new NotionError(response.status, await notionErrorCode(response));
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

function snapshotResponse(snapshot) {
  return json(
    { generatedAt: snapshot.generatedAt, source: "snapshot", books: presentBooks(snapshot.books) },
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
          { generatedAt: payload.generatedAt, source: "notion", books: presentBooks(payload.books) },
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
  return json({ generatedAt, source: "notion", books: presentBooks(books) }, 200, CLIENT_CACHE);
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
