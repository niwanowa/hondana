import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { resetAccessKeyCache } from "../functions/_lib/access.js";
import { notionCacheKey } from "../functions/_lib/http.js";
import { onRequest } from "../functions/api/books/[id].js";
import { AUD, TEAM, claims, makeKey, mockFetch, sign } from "../testing/access-jwt.js";

const ORIGIN = "https://hondana.example";
const COMPACT = "0123456789abcdef0123456789abcdef";
const DASHED = "01234567-89ab-cdef-0123-456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const SECRET = "notion-test-value";
const NOTION_PAGE_URL = `https://api.notion.com/v1/pages/${DASHED}`;
const key = await makeKey("k1");
const accessEnv = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };

function snapshot() {
  return {
    generatedAt: "2026-01-01T00:00:00.000Z",
    extra: "kept",
    books: [
      { id: COMPACT, title: "一冊目", status: ["完結"], finishedOn: null },
      { id: OTHER, title: "二冊目", status: [], finishedOn: "2026-01-02" },
    ],
  };
}

// In-memory KV. `failPut` makes put throw once.
function kv(initial) {
  const store = { snapshot: initial === null ? null : JSON.stringify(initial) };
  return {
    store,
    puts: 0,
    failPut: false,
    async get(name, type) {
      assert.equal(name, "snapshot");
      assert.equal(type, "json");
      return store.snapshot === null ? null : JSON.parse(store.snapshot);
    },
    async put(name, value) {
      assert.equal(name, "snapshot");
      this.puts += 1;
      if (this.failPut) throw new Error("kv down");
      store.snapshot = value;
    },
    read() {
      return store.snapshot === null ? null : JSON.parse(store.snapshot);
    },
  };
}

let mock;
let notion;
let notionCalls;
let token;
let logged;
let originalError;
let originalCaches;

beforeEach(async () => {
  resetAccessKeyCache();
  originalError = console.error;
  originalCaches = globalThis.caches;
  delete globalThis.caches;
  logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  notionCalls = [];
  notion = async (url, init) => {
    notionCalls.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({ object: "page", id: DASHED });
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

function patch(id, body, { jwt = token, method = "PATCH", type = "application/json", origin, url } = {}) {
  const headers = new Headers();
  if (jwt) headers.set("Cf-Access-Jwt-Assertion", jwt);
  if (type) headers.set("Content-Type", type);
  if (origin) headers.set("Origin", origin);
  const init = { method, headers };
  if (body !== undefined && method !== "GET") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return { request: new Request(url ?? `${ORIGIN}/api/books/${encodeURIComponent(id)}`, init), params: { id } };
}

function call(bookshelf, req, extraEnv = {}) {
  return onRequest({ env: { ...accessEnv, NOTION_TOKEN: SECRET, BOOKSHELF: bookshelf, ...extraEnv }, ...req });
}

async function expectError(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  const body = await response.json();
  assert.equal(typeof body.error, "string");
  return body;
}

test("rejects a request without a valid Access JWT before touching Notion or KV", async () => {
  const shelf = kv(snapshot());
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }, { jwt: null })), 401);
  const forged = await sign(await makeKey("k1"), claims());
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }, { jwt: forged })), 401);
  const noAccess = await onRequest({
    env: { NOTION_TOKEN: SECRET, BOOKSHELF: shelf },
    ...patch(COMPACT, { finishedOn: "2026-11-22" }),
  });
  await expectError(noAccess, 401);
  assert.equal(notionCalls.length, 0);
  assert.equal(shelf.puts, 0);
  assert.deepEqual(logged, [
    "access: rejected reason=missing",
    "access: rejected reason=signature",
    "access: rejected reason=not-configured",
  ]);
  assert.ok(logged.every((line) => !line.includes(token)));
});

test("the local bypass needs the flag and a loopback host", async () => {
  const shelf = kv(snapshot());
  const env = { HONDANA_LOCAL_DEV_NO_ACCESS: "1" };
  const local = await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }, {
    jwt: null,
    url: `http://localhost:8788/api/books/${COMPACT}`,
  }), env);
  assert.equal(local.status, 200);
  const remote = await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }, { jwt: null }), env);
  assert.equal(remote.status, 401);
});

test("sets 読了日 in Notion first, then patches only that book in the KV snapshot", async () => {
  const shelf = kv(snapshot());
  let kvPutsAtNotionCall = null;
  notion = async (url, init) => {
    kvPutsAtNotionCall = shelf.puts;
    notionCalls.push({ url, init, body: JSON.parse(init.body) });
    return Response.json({ object: "page", id: DASHED });
  };
  const response = await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { id: COMPACT, finishedOn: "2026-11-22" });

  assert.equal(kvPutsAtNotionCall, 0, "Notion is written before KV");
  assert.equal(notionCalls.length, 1);
  const [{ url, init, body }] = notionCalls;
  assert.equal(url, NOTION_PAGE_URL, "the compact id is sent to Notion as a dashed UUID");
  assert.equal(init.method, "PATCH");
  assert.equal(init.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(init.headers["Notion-Version"], "2025-09-03");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(body, { properties: { 読了日: { date: { start: "2026-11-22" } } } });

  const stored = shelf.read();
  const expected = snapshot();
  expected.books[0].finishedOn = "2026-11-22";
  assert.deepEqual(stored, expected, "other books and fields are unchanged");
  assert.deepEqual(logged, []);
});

test("clears 読了日 with null (and with an empty string)", async () => {
  const shelf = kv(snapshot());
  const response = await call(shelf, patch(OTHER, { finishedOn: null }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: OTHER, finishedOn: null });
  assert.equal(notionCalls[0].url, "https://api.notion.com/v1/pages/fedcba98-7654-3210-fedc-ba9876543210");
  assert.deepEqual(notionCalls[0].body, { properties: { 読了日: { date: null } } });
  assert.equal(shelf.read().books[1].finishedOn, null);

  const again = await call(shelf, patch(OTHER, { finishedOn: "" }));
  assert.equal(again.status, 200);
  assert.deepEqual(notionCalls[1].body, { properties: { 読了日: { date: null } } });
});

test("accepts the dashed UUID for a snapshot that stores the compact id", async () => {
  const shelf = kv(snapshot());
  const response = await call(shelf, patch(DASHED.toUpperCase(), { finishedOn: "2026-11-20" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: COMPACT, finishedOn: "2026-11-20" });
  assert.equal(notionCalls[0].url, NOTION_PAGE_URL);
  assert.equal(shelf.read().books[0].finishedOn, "2026-11-20");
});

test("400 for a malformed id or bad finishedOn, without touching Notion or KV", async () => {
  const shelf = kv(snapshot());
  for (const id of ["sample-manga-1", "../../v1/users/me", COMPACT.slice(2), ""]) {
    await expectError(await call(shelf, patch(id, { finishedOn: "2026-11-22" })), 400);
  }
  for (const body of [
    { finishedOn: "2026-02-31" },
    { finishedOn: "2026-11-22T10:00:00+09:00" },
    { finishedOn: "2026/11/22" },
    { finishedOn: 1 },
    {},
    { finishedOn: "2026-11-22", title: "x" },
    "not json",
    "[]",
  ]) {
    await expectError(await call(shelf, patch(COMPACT, body)), 400);
  }
  const big = JSON.stringify({ finishedOn: "2026-11-22", pad: "x".repeat(2000) });
  await expectError(await call(shelf, patch(COMPACT, big)), 400);
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }, { type: "text/plain" })), 415);
  assert.equal(notionCalls.length, 0);
  assert.equal(shelf.puts, 0);
});

test("404 when the id is not in the current snapshot", async () => {
  const shelf = kv(snapshot());
  const body = await expectError(await call(shelf, patch("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { finishedOn: null })), 404);
  assert.equal(body.error, "その本は本棚にありません");
  assert.equal(notionCalls.length, 0);
  assert.equal(shelf.puts, 0);
});

test("503 when NOTION_TOKEN, the KV binding or the snapshot is missing", async () => {
  const shelf = kv(snapshot());
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: null }), { NOTION_TOKEN: "" }), 503);
  await expectError(await call(undefined, patch(COMPACT, { finishedOn: null })), 503);
  await expectError(await call(kv(null), patch(COMPACT, { finishedOn: null })), 503);
  assert.equal(notionCalls.length, 0);
  assert.equal(shelf.puts, 0);
  assert.ok(logged.includes("finished: write refused code=no_notion_token"));
});

test("a Notion failure does not write KV and logs only status and code", async () => {
  const shelf = kv(snapshot());
  notion = async () =>
    Response.json({ object: "error", code: "object_not_found", message: `nope ${SECRET}` }, { status: 404 });
  const body = await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" })), 502);
  assert.match(body.error, /Notion/);
  assert.equal(shelf.puts, 0);
  assert.deepEqual(shelf.read(), snapshot());
  assert.deepEqual(logged, ["notion: page update failed status=404 code=object_not_found"]);

  logged.length = 0;
  notion = async () => {
    throw new TypeError("network down");
  };
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" })), 502);
  assert.equal(shelf.puts, 0);
  assert.deepEqual(logged, ["notion: page update failed status=none code=TypeError"]);
  assert.ok(logged.every((line) => !line.includes(SECRET) && !line.includes("Bearer")));
});

test("a KV failure after Notion succeeded is an error, and a retry completes it", async () => {
  const shelf = kv(snapshot());
  shelf.failPut = true;
  const body = await expectError(await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" })), 502);
  assert.equal(body.notionUpdated, true);
  assert.equal(notionCalls.length, 1);
  assert.deepEqual(shelf.read(), snapshot(), "the stored snapshot is unchanged");
  assert.deepEqual(logged, ["finished: snapshot write failed code=Error"]);

  shelf.failPut = false;
  const retry = await call(shelf, patch(COMPACT, { finishedOn: "2026-11-22" }));
  assert.equal(retry.status, 200);
  assert.equal(notionCalls.length, 2);
  assert.deepEqual(notionCalls[1].body, notionCalls[0].body, "the retry sends the same absolute value");
  assert.equal(shelf.read().books[0].finishedOn, "2026-11-22");
});

test("only PATCH from the same origin is accepted", async () => {
  const shelf = kv(snapshot());
  const get = await call(shelf, patch(COMPACT, undefined, { method: "GET", type: null }));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("Allow"), "PATCH");
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: null }, { method: "POST" })), 405);
  await expectError(await call(shelf, patch(COMPACT, { finishedOn: null }, { origin: "https://evil.example" })), 403);
  const same = await call(shelf, patch(COMPACT, { finishedOn: null }, { origin: ORIGIN }));
  assert.equal(same.status, 200);
  assert.equal(notionCalls.length, 1);
});

test("drops this location's cached live Notion result after a write", async () => {
  const deleted = [];
  globalThis.caches = { default: { async delete(req) { deleted.push(req.url); return true; } } };
  const shelf = kv(snapshot());
  const response = await call(shelf, patch(COMPACT, { finishedOn: null }), { NOTION_DATA_SOURCE_ID: "source-1" });
  assert.equal(response.status, 200);
  assert.deepEqual(deleted, [await notionCacheKey(`${ORIGIN}/api/books`, "source-1")]);
});
