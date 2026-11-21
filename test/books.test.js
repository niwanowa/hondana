import assert from "node:assert/strict";
import test from "node:test";
import { onRequestGet } from "../functions/api/books.js";

const snapshot = {
  generatedAt: "2026-01-01T00:00:00.000Z",
  books: [{ id: "snap-1", title: "スナップショット" }],
};

function kv(value) {
  return {
    async get(key, type) {
      assert.equal(key, "snapshot");
      assert.equal(type, "json");
      return value;
    },
  };
}

test("reads a KV snapshot when Notion is not configured", async () => {
  const response = await onRequestGet({ env: { BOOKSHELF: kv(snapshot) } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, max-age=60");
  assert.deepEqual(await response.json(), {
    generatedAt: snapshot.generatedAt,
    source: "snapshot",
    books: snapshot.books,
  });
});

test("returns 503 when no snapshot is stored", async () => {
  const response = await onRequestGet({ env: { BOOKSHELF: kv(null) } });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { error: "本棚データを取得できませんでした" });
});

test("queries Notion, caches the mapped books, and falls back to KV", async () => {
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(request) {
        const hit = store.get(request.url);
        return hit ? hit.clone() : undefined;
      },
      async put(request, response) {
        store.set(request.url, response.clone());
      },
    },
  };

  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.equal(url, "https://api.notion.com/v1/data_sources/source-1/query");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, "Bearer notion-test-value");
    assert.equal(init.headers["Notion-Version"], "2025-09-03");
    const body = JSON.parse(init.body);
    assert.equal(body.page_size, 100);
    if (!body.start_cursor) {
      return Response.json({
        results: [{ id: "page-1", properties: { 作品名: { title: [{ plain_text: "一冊目" }] } } }],
        has_more: true,
        next_cursor: "next-1",
      });
    }
    assert.equal(body.start_cursor, "next-1");
    return Response.json({
      results: [{ id: "page-2", properties: { 作品名: { title: [{ plain_text: "二冊目" }] } } }],
      has_more: false,
    });
  };

  const env = {
    NOTION_TOKEN: "notion-test-value",
    NOTION_DATA_SOURCE_ID: "source-1",
    BOOKSHELF: kv(snapshot),
  };

  try {
    const first = await onRequestGet({ env });
    assert.equal(first.headers.get("Cache-Control"), "private, max-age=60");
    const payload = await first.json();
    assert.equal(payload.source, "notion");
    assert.deepEqual(payload.books.map((book) => book.title), ["一冊目", "二冊目"]);
    assert.equal(calls, 2);

    const second = await onRequestGet({ env });
    assert.equal((await second.json()).source, "notion");
    assert.equal(calls, 2);

    globalThis.fetch = async () => {
      throw new Error("notion down");
    };
    store.clear();
    const fallback = await onRequestGet({ env });
    assert.equal(fallback.status, 200);
    assert.equal((await fallback.json()).source, "snapshot");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
