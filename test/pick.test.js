import assert from "node:assert/strict";
import test from "node:test";
import { excludeFinished, filterByKind, hasFinished, isFinished, pickDifferent } from "../public/js/pick.js";

const books = [
  { id: "a", kind: "漫画", status: [], finishedOn: null },
  { id: "b", kind: "漫画", status: ["完結"], finishedOn: "2026-11-01" },
  { id: "c", kind: "技術書", status: ["完結"], finishedOn: null },
];

test("never repeats the current book when more than one candidate exists", () => {
  for (let i = 0; i < 200; i += 1) {
    const picked = pickDifferent(books, "a", () => i / 200);
    assert.notEqual(picked.id, "a");
  }
  assert.equal(pickDifferent(books, "a", () => 0).id, "b");
  assert.equal(pickDifferent(books, "a", () => 0.999).id, "c");
});

test("returns the only book even when it is the current one", () => {
  assert.equal(pickDifferent([{ id: "only" }], "only", () => 0.2).id, "only");
  assert.equal(pickDifferent([], "only"), null);
});

test("read means finishedOn (Notion 読了日) is set; 状態 is ignored", () => {
  assert.equal(isFinished({ finishedOn: "2026-11-22" }), true);
  assert.equal(isFinished({ finishedOn: null }), false);
  assert.equal(isFinished({ finishedOn: "" }), false);
  assert.equal(isFinished({}), false, "an older snapshot without the field is unread");
  assert.equal(isFinished({ status: ["読了"] }), false, "a 読了 status no longer counts");
  assert.equal(isFinished({ status: ["読了"], finishedOn: null }), false);
  assert.equal(isFinished(null), false);
});

test("shows the finished filter only when some book has finishedOn", () => {
  const library = [
    { id: "1", status: ["未購入続刊あり"], finishedOn: null },
    { id: "2", status: ["完結", "読了"] },
    { id: "3", status: ["完結"], finishedOn: "" },
  ];
  assert.equal(hasFinished(library), false);
  assert.equal(hasFinished([...library, { id: "4", status: [], finishedOn: "2026-01-02" }]), true);
  assert.equal(hasFinished(null), false);
});

test("filters kind and finished books before a different pick", () => {
  assert.equal(hasFinished(books), true);
  const manga = excludeFinished(filterByKind(books, "漫画"), true);
  assert.deepEqual(manga.map((book) => book.id), ["a"]);
  assert.equal(pickDifferent(manga, "a").id, "a");

  const all = excludeFinished(filterByKind(books, "全部"), true);
  assert.deepEqual(all.map((book) => book.id), ["a", "c"]);

  const pool = excludeFinished(filterByKind(books, "全部"), false);
  assert.equal(pool.length, 3);
  for (let i = 0; i < 30; i += 1) {
    assert.notEqual(pickDifferent(pool, "b", Math.random).id, "b");
  }
});
