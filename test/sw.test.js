import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://hondana.example";

function loadWorker({ fetchImpl } = {}) {
  const listeners = {};
  const puts = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    skipWaiting() {},
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async () => ({ put: async (request) => puts.push(new URL(request.url).pathname), addAll: async () => {} }),
    match: async () => undefined,
    keys: async () => [],
    delete: async () => true,
  };
  vm.runInNewContext(source, { self, caches, fetch: fetchImpl, URL, Response, Promise });
  return { listeners, puts };
}

function dispatch(listeners, url, method = "GET") {
  let responded = null;
  listeners.fetch({
    request: { url, method },
    respondWith: (value) => {
      responded = value;
    },
  });
  return responded;
}

test("the service worker parses as a classic script", () => {
  assert.doesNotThrow(() => new vm.Script(source));
});

test("/api/books and Access endpoints pass straight through and are never cached", () => {
  const { listeners, puts } = loadWorker({ fetchImpl: async () => assert.fail("must not fetch") });
  assert.equal(dispatch(listeners, `${ORIGIN}/api/books`), null);
  assert.equal(dispatch(listeners, `${ORIGIN}/api/books?x=1`), null);
  assert.equal(dispatch(listeners, `${ORIGIN}/cdn-cgi/access/login`), null);
  assert.equal(dispatch(listeners, "https://ebook-assets.dmm.com/cover.jpg"), null);
  assert.deepEqual(puts, []);
});

test("static files are cached, but redirected responses (Access login) are not", async () => {
  const ok = { ok: true, redirected: false, type: "basic", clone() { return this; } };
  const redirected = { ...ok, redirected: true };
  let next = ok;
  const { listeners, puts } = loadWorker({ fetchImpl: async () => next });
  await dispatch(listeners, `${ORIGIN}/js/app.js`);
  next = redirected;
  await dispatch(listeners, `${ORIGIN}/css/app.css`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(puts, ["/js/app.js"]);
});
