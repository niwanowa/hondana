import assert from "node:assert/strict";
import test from "node:test";
import {
  dateOnly,
  finishedOnProperty,
  isCalendarDate,
  normalizePageId,
  parseFinishedOnInput,
} from "../functions/_lib/finished.js";
import { formatFinishedOn, saveFinishedOn, todayInTokyo, withFinishedOn } from "../public/js/finished.js";

const COMPACT = "0123456789abcdef0123456789abcdef";
const DASHED = "01234567-89ab-cdef-0123-456789abcdef";

test("isCalendarDate accepts only real YYYY-MM-DD dates", () => {
  for (const ok of ["2026-11-22", "2024-02-29", "2000-02-29", "2026-12-31", "2026-01-01"]) {
    assert.equal(isCalendarDate(ok), true, ok);
  }
  for (const bad of [
    "2026-02-31", "2026-02-29", "1900-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "2026-01-00",
    "2026-1-05", "26-01-05", "2026/01/05", "2026-01-05T00:00:00Z", " 2026-01-05", "0000-01-01",
    "", null, undefined, 20260105,
  ]) {
    assert.equal(isCalendarDate(bad), false, String(bad));
  }
});

test("dateOnly keeps the calendar date of a Notion start value", () => {
  assert.equal(dateOnly("2026-11-22"), "2026-11-22");
  assert.equal(dateOnly("2026-11-22T23:30:00.000+09:00"), "2026-11-22");
  assert.equal(dateOnly("2026-02-31"), null);
  assert.equal(dateOnly("yesterday"), null);
  assert.equal(dateOnly(""), null);
  assert.equal(dateOnly(null), null);
});

test("normalizePageId accepts the compact slug and the dashed UUID", () => {
  assert.equal(normalizePageId(COMPACT), DASHED);
  assert.equal(normalizePageId(COMPACT.toUpperCase()), DASHED);
  assert.equal(normalizePageId(DASHED), DASHED);
  assert.equal(normalizePageId(DASHED.toUpperCase()), DASHED);
  for (const bad of ["", "sample-manga-1", COMPACT.slice(1), `${COMPACT}0`, "0123456789abcdef0123456789abcdeg",
    "0123-4567-89ab-cdef-0123456789abcdef", "../../v1/users", null, 42]) {
    assert.equal(normalizePageId(bad), "", String(bad));
  }
});

test("parseFinishedOnInput takes a date, null or empty string, and nothing else", () => {
  assert.deepEqual(parseFinishedOnInput({ finishedOn: "2026-11-22" }), { ok: true, value: "2026-11-22" });
  assert.deepEqual(parseFinishedOnInput({ finishedOn: null }), { ok: true, value: null });
  assert.deepEqual(parseFinishedOnInput({ finishedOn: "" }), { ok: true, value: null });
  for (const bad of [
    {}, null, [], "2026-11-22", { finishedOn: "2026-02-31" }, { finishedOn: "2026-11-22T10:00:00Z" },
    { finishedOn: "11/22/2026" }, { finishedOn: 20261122 }, { finishedOn: false }, { finishedOn: undefined },
    { finishedOn: "2026-11-22", status: ["読了"] }, { finished: "2026-11-22" },
  ]) {
    assert.equal(parseFinishedOnInput(bad).ok, false, JSON.stringify(bad));
  }
});

test("finishedOnProperty writes a date start or clears the date", () => {
  assert.deepEqual(finishedOnProperty("2026-11-22"), { 読了日: { date: { start: "2026-11-22" } } });
  assert.deepEqual(finishedOnProperty(null), { 読了日: { date: null } });
});

test("todayInTokyo uses Japan time whatever the device zone is", () => {
  assert.equal(todayInTokyo(new Date("2026-11-21T14:59:59Z")), "2026-11-21");
  assert.equal(todayInTokyo(new Date("2026-11-21T15:00:00Z")), "2026-11-22");
  assert.equal(todayInTokyo(new Date("2026-12-31T16:00:00Z")), "2027-01-01");
});

test("formatFinishedOn and withFinishedOn", () => {
  assert.equal(formatFinishedOn("2026-01-05"), "2026年1月5日");
  assert.equal(formatFinishedOn(null), "");
  const books = [{ id: "a", finishedOn: null }, { id: "b", finishedOn: "2026-01-01" }];
  const next = withFinishedOn(books, "a", "2026-11-22");
  assert.deepEqual(next, [{ id: "a", finishedOn: "2026-11-22" }, { id: "b", finishedOn: "2026-01-01" }]);
  assert.equal(books[0].finishedOn, null, "the original array is not mutated");
  assert.notEqual(next[0], books[0]);
  assert.equal(next[1], books[1]);
});

test("saveFinishedOn sends a JSON PATCH and reads the result", async () => {
  let seen;
  const ok = await saveFinishedOn(COMPACT, "2026-11-22", async (url, init) => {
    seen = { url, init };
    return Response.json({ id: COMPACT, finishedOn: "2026-11-22" });
  });
  assert.deepEqual(ok, { ok: true, finishedOn: "2026-11-22" });
  assert.equal(seen.url, `/api/books/${COMPACT}`);
  assert.equal(seen.init.method, "PATCH");
  assert.equal(seen.init.headers["Content-Type"], "application/json");
  assert.equal(seen.init.redirect, "manual");
  assert.deepEqual(JSON.parse(seen.init.body), { finishedOn: "2026-11-22" });

  const cleared = await saveFinishedOn("a/b", null, async (url, init) => {
    assert.equal(url, "/api/books/a%2Fb");
    assert.deepEqual(JSON.parse(init.body), { finishedOn: null });
    return Response.json({ id: "a/b", finishedOn: null });
  });
  assert.deepEqual(cleared, { ok: true, finishedOn: null });
});

test("saveFinishedOn reports server, auth and network failures in Japanese", async () => {
  const server = await saveFinishedOn("x", null, async () => Response.json({ error: "その本は本棚にありません" }, { status: 404 }));
  assert.deepEqual(server, { ok: false, auth: false, message: "その本は本棚にありません" });

  const auth = await saveFinishedOn("x", null, async () => Response.json({ error: "ログインが必要です" }, { status: 401 }));
  assert.equal(auth.ok, false);
  assert.equal(auth.auth, true);

  const login = await saveFinishedOn("x", null, async () =>
    new Response("<html>login</html>", { status: 200, headers: { "Content-Type": "text/html" } }));
  assert.equal(login.auth, true);

  const offline = await saveFinishedOn("x", null, async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.auth, false);
  assert.match(offline.message, /保存できませんでした/);
});
