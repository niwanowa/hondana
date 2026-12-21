import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { resetAccessKeyCache } from "../functions/_lib/access.js";
import { notionCacheKey, onRequestGet } from "../functions/api/books.js";
import { AUD, TEAM, claims, makeKey, mockFetch, request, sign } from "../testing/access-jwt.js";

const snapshot = {
  generatedAt: "2026-01-01T00:00:00.000Z",
  books: [{ id: "snap-1", title: "スナップショット" }],
};
const NOTION_URL = "https://api.notion.com/v1/data_sources/source-1/query";
const SECRET = "notion-test-value";
const key = await makeKey("k1");
const accessEnv = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };

function kv(value) {
  return {
    async get(name, type) {
      assert.equal(name, "snapshot");
      assert.equal(type, "json");
      return value;
    },
  };
}

function memoryCache() {
  const store = new Map();
  return {
    store,
    default: {
      async match(req) {
        const hit = store.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req, response) {
        store.set(req.url, response.clone());
      },
    },
  };
}

function page(id, title) {
  return { id, properties: { 作品名: { title: [{ plain_text: title }] } } };
}

let originalCaches;
let originalError;
let logged;
let mock;
let notion;
let token;

beforeEach(async () => {
  resetAccessKeyCache();
  originalCaches = globalThis.caches;
  originalError = console.error;
  logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  notion = async () => {
    throw new Error("notion not expected");
  };
  mock = mockFetch([key], (url, init) => notion(url, init));
  token = await sign(key, claims({ email: "user@example.invalid" }));
});

afterEach(() => {
  mock.restore();
  console.error = originalError;
  if (originalCaches === undefined) delete globalThis.caches;
  else globalThis.caches = originalCaches;
});

function call(env, req = request(token)) {
  return onRequestGet({ env: { ...accessEnv, ...env }, request: req });
}

const notionEnv = (bookshelf) => ({ NOTION_TOKEN: SECRET, NOTION_DATA_SOURCE_ID: "source-1", BOOKSHELF: bookshelf });

test("reads a KV snapshot when Notion is not configured", async () => {
  const response = await call({ BOOKSHELF: kv(snapshot) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, max-age=60");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), {
    generatedAt: snapshot.generatedAt,
    source: "snapshot",
    books: snapshot.books,
  });
});

test("a snapshot holding with more volumes replaces the account and the link", async () => {
  const richer = {
    generatedAt: snapshot.generatedAt,
    books: [{
      id: "work-1",
      title: "架空の作品",
      accounts: ["アカウントA", "アカウントB"],
      stores: ["DMMブックス", "Kindle"],
      volumes: "1〜15巻",
      url: "https://book.dmm.com/product/1/",
      cover: "https://ebook-assets.dmm.com/a.jpg",
      holdings: [
        { account: "アカウントA", volumes: "", url: "https://book.dmm.com/product/1/", cover: "https://ebook-assets.dmm.com/a.jpg", stores: ["DMMブックス"] },
        { account: "アカウントB", volumes: "1〜15巻", url: "https://www.amazon.co.jp/dp/B000TEST01", cover: "https://m.media-amazon.com/images/P/B000TEST01.01.LZZZZZZZ.jpg", stores: ["Kindle"] },
      ],
    }],
  };
  const response = await call({ BOOKSHELF: kv(richer) });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.books[0].url, "https://www.amazon.co.jp/dp/B000TEST01");
  assert.deepEqual(body.books[0].accounts, ["アカウントB"]);
  assert.equal("holdings" in body.books[0], false);
});

test("returns 503 when no snapshot is stored", async () => {
  const response = await call({ BOOKSHELF: kv(null) });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "本棚データを取得できませんでした" });
});

test("returns 401 without an Access JWT", async () => {
  const response = await call({ BOOKSHELF: kv(snapshot) }, request(null));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "ログインが必要です" });
});

test("returns 401 for a forged JWT", async () => {
  const forged = await sign(await makeKey("k1"), claims());
  const response = await call({ BOOKSHELF: kv(snapshot) }, request(forged));
  assert.equal(response.status, 401);
});

test("returns 401 when the Access variables are unset, even with a valid token", async () => {
  const response = await onRequestGet({ env: { BOOKSHELF: kv(snapshot) }, request: request(token) });
  assert.equal(response.status, 401);
  assert.equal(mock.calls.certs, 0);
});

test("accepts a service-token JWT without an email", async () => {
  const service = await sign(key, claims({ common_name: "client-id.access" }));
  const response = await call({ BOOKSHELF: kv(snapshot) }, request(service));
  assert.equal(response.status, 200);
});

test("the local bypass needs the flag and a loopback host", async () => {
  const env = { BOOKSHELF: kv(snapshot), HONDANA_LOCAL_DEV_NO_ACCESS: "1" };
  const local = await onRequestGet({ env, request: request(null, "http://localhost:8788/api/books") });
  assert.equal(local.status, 200);
  const remote = await onRequestGet({ env, request: request(null, "https://hondana.example/api/books") });
  assert.equal(remote.status, 401);
  const noFlag = await onRequestGet({
    env: { BOOKSHELF: kv(snapshot) },
    request: request(null, "http://127.0.0.1:8788/api/books"),
  });
  assert.equal(noFlag.status, 401);
});

test("queries Notion, caches the mapped books, and falls back to KV", async () => {
  const cache = memoryCache();
  globalThis.caches = cache;
  let calls = 0;
  notion = async (url, init) => {
    calls += 1;
    assert.equal(url, NOTION_URL);
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, `Bearer ${SECRET}`);
    assert.equal(init.headers["Notion-Version"], "2025-09-03");
    assert.ok(init.signal instanceof AbortSignal, "Notion fetch has a timeout signal");
    const body = JSON.parse(init.body);
    assert.equal(body.page_size, 100);
    if (!body.start_cursor) {
      return Response.json({ results: [page("page-1", "一冊目")], has_more: true, next_cursor: "next-1" });
    }
    assert.equal(body.start_cursor, "next-1");
    return Response.json({ results: [page("page-2", "二冊目")], has_more: false });
  };
  const env = notionEnv(kv(snapshot));

  const first = await call(env);
  assert.equal(first.headers.get("Cache-Control"), "private, max-age=60");
  const payload = await first.json();
  assert.equal(payload.source, "notion");
  assert.deepEqual(payload.books.map((book) => book.title), ["一冊目", "二冊目"]);
  assert.equal(calls, 2);

  const second = await call(env);
  assert.equal((await second.json()).source, "notion");
  assert.equal(calls, 2);

  notion = async () => {
    throw new TypeError("network down");
  };
  cache.store.clear();
  const fallback = await call(env);
  assert.equal(fallback.status, 200);
  assert.equal((await fallback.json()).source, "snapshot");
  assert.deepEqual(logged, ["notion: query failed status=none code=TypeError"]);
});

test("falls back to the snapshot when Notion answers !ok, logging only status and code", async () => {
  globalThis.caches = memoryCache();
  notion = async () =>
    Response.json({ object: "error", code: "unauthorized", message: `bad ${SECRET}` }, { status: 401 });
  const response = await call(notionEnv(kv(snapshot)));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).source, "snapshot");
  assert.deepEqual(logged, ["notion: query failed status=401 code=unauthorized"]);
  assert.ok(logged.every((line) => !line.includes(SECRET) && !line.includes("Bearer")));
});

test("a failure mid-pagination returns the snapshot, not a partial shelf, and caches nothing", async () => {
  const cache = memoryCache();
  globalThis.caches = cache;
  notion = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!body.start_cursor) {
      return Response.json({ results: [page("page-1", "一冊目")], has_more: true, next_cursor: "c2" });
    }
    return Response.json({ code: "rate_limited" }, { status: 429 });
  };
  const response = await call(notionEnv(kv(snapshot)));
  const payload = await response.json();
  assert.equal(payload.source, "snapshot");
  assert.deepEqual(payload.books, snapshot.books);
  assert.equal(cache.store.size, 0);
  assert.deepEqual(logged, ["notion: query failed status=429 code=rate_limited"]);
});

test("returns 503 when Notion fails and no snapshot exists", async () => {
  globalThis.caches = memoryCache();
  notion = async () => new Response("oops", { status: 500 });
  const response = await call(notionEnv(kv(null)));
  assert.equal(response.status, 503);
  assert.deepEqual(logged, ["notion: query failed status=500 code=unknown"]);
});

test("cache keys differ by origin and data source, and hide the id", async () => {
  const prod = await notionCacheKey("https://hondana.example/api/books", "source-1");
  const preview = await notionCacheKey("https://preview.example.pages.dev/api/books", "source-1");
  const other = await notionCacheKey("https://hondana.example/api/books", "source-2");
  assert.notEqual(prod, preview);
  assert.notEqual(prod, other);
  assert.ok(prod.startsWith("https://hondana.example/"));
  assert.ok(!prod.includes("source-1"));
  assert.equal(prod, await notionCacheKey("https://hondana.example/other?x=1", "source-1"));
});
