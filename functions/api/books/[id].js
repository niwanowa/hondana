// PATCH /api/books/:id — sets or clears one book's 読了日 (finishedOn).
//
// This is the only write the app makes, and it touches nothing but 読了日:
//   1. Notion: PATCH /v1/pages/{id} with the date property 読了日.
//   2. KV: rewrite the `snapshot` key with that one book's finishedOn changed,
//      so the next GET /api/books from the snapshot already shows it.
// Notion is written first because it is the source of truth. Both steps set an
// absolute value, so a retry after any failure is safe.

import { verifyAccessRequest } from "../../_lib/access.js";
import { finishedOnProperty, normalizePageId, parseFinishedOnInput } from "../../_lib/finished.js";
import {
  NOTION_TIMEOUT_MS,
  NOTION_VERSION,
  NO_STORE,
  errorName,
  json,
  localBypass,
  notionCacheKey,
  notionErrorCode,
  unauthorized,
} from "../../_lib/http.js";

const MAX_BODY_BYTES = 1024;

function fail(status, error, extra = {}) {
  return json({ error, ...extra }, status, NO_STORE, status === 405 ? { Allow: "PATCH" } : {});
}

async function readRawSnapshot(env) {
  const raw = await env.BOOKSHELF.get("snapshot", "json");
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.books)) return null;
  return raw;
}

function matches(book, pageId) {
  return Boolean(book) && typeof book.id === "string" && normalizePageId(book.id) === pageId;
}

async function patchNotion(token, pageId, finishedOn) {
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ properties: finishedOnProperty(finishedOn) }),
    signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
  });
  if (!response.ok) {
    return { ok: false, status: response.status, code: await notionErrorCode(response) };
  }
  return { ok: true };
}

// A live (Notion) GET keeps its result in caches.default for ~5 minutes. Drop
// this location's copy so a reload here shows the change. Best effort only.
async function dropLiveCache(request, env) {
  const dataSourceId = env.NOTION_DATA_SOURCE_ID;
  if (!dataSourceId || typeof caches === "undefined" || !caches?.default) return;
  try {
    await caches.default.delete(new Request(await notionCacheKey(request.url, dataSourceId), { method: "GET" }));
  } catch {
    // The cache expires on its own.
  }
}

async function readBody(request) {
  const type = request.headers.get("Content-Type") || "";
  if (!/^application\/json\s*(;|$)/i.test(type)) return { status: 415 };
  let text;
  try {
    text = await request.text();
  } catch {
    return { status: 400 };
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return { status: 400 };
  try {
    return { status: 200, body: JSON.parse(text) };
  } catch {
    return { status: 400 };
  }
}

// Cross-site pages cannot send this request: a JSON PATCH needs a CORS
// preflight this function never approves, and a present Origin must match.
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function onRequest(context) {
  const env = context?.env ?? {};
  const request = context?.request;

  if (!localBypass(request, env)) {
    const access = await verifyAccessRequest(request, env);
    if (!access.ok) {
      console.error(`access: rejected reason=${access.reason}`);
      return unauthorized();
    }
  }

  if (request.method !== "PATCH") return fail(405, "この操作はできません");
  if (!sameOrigin(request)) return fail(403, "この操作はできません");

  const token = env.NOTION_TOKEN;
  if (!token) {
    console.error("finished: write refused code=no_notion_token");
    return fail(503, "読了の記録が設定されていません");
  }
  if (!env.BOOKSHELF || typeof env.BOOKSHELF.get !== "function" || typeof env.BOOKSHELF.put !== "function") {
    console.error("finished: write refused code=no_kv");
    return fail(503, "読了の記録が設定されていません");
  }

  const pageId = normalizePageId(String(context?.params?.id ?? ""));
  if (!pageId) return fail(400, "本の指定が正しくありません");

  const read = await readBody(request);
  if (read.status === 415) return fail(415, "JSON で送ってください");
  const input = read.status === 200 ? parseFinishedOnInput(read.body) : { ok: false };
  if (!input.ok) return fail(400, "読了日は YYYY-MM-DD の日付か null で指定してください");
  const finishedOn = input.value;

  let snapshot;
  try {
    snapshot = await readRawSnapshot(env);
  } catch (error) {
    console.error(`finished: snapshot read failed code=${errorName(error)}`);
    snapshot = null;
  }
  if (!snapshot) return fail(503, "本棚データを取得できませんでした");
  const book = snapshot.books.find((item) => matches(item, pageId));
  if (!book) return fail(404, "その本は本棚にありません");

  // 1. Notion (source of truth).
  let notion;
  try {
    notion = await patchNotion(token, pageId, finishedOn);
  } catch (error) {
    notion = { ok: false, status: "none", code: errorName(error) };
  }
  if (!notion.ok) {
    console.error(`notion: page update failed status=${notion.status} code=${notion.code}`);
    return fail(502, "Notion に保存できませんでした。もう一度試してください。");
  }

  // 2. KV snapshot. Only this book's finishedOn changes.
  const next = {
    ...snapshot,
    books: snapshot.books.map((item) => (matches(item, pageId) ? { ...item, finishedOn } : item)),
  };
  try {
    await env.BOOKSHELF.put("snapshot", JSON.stringify(next));
  } catch (error) {
    console.error(`finished: snapshot write failed code=${errorName(error)}`);
    return fail(502, "Notion には保存しましたが、本棚データを更新できませんでした。もう一度試してください。", {
      notionUpdated: true,
    });
  }

  await dropLiveCache(request, env);
  return json({ id: book.id, finishedOn }, 200, NO_STORE);
}
