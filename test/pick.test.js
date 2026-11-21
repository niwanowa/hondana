import assert from "node:assert/strict";
import test from "node:test";
import { excludeFinished, filterByKind, hasFinished, pickDifferent } from "../public/js/pick.js";

const books = [
  { id: "a", kind: "漫画", status: [] },
  { id: "b", kind: "漫画", status: ["読了"] },
  { id: "c", kind: "技術書", status: ["完結"] },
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

test("filters kind and finished books before a different pick", () => {
  assert.equal(hasFinished(books), true);
  const manga = excludeFinished(filterByKind(books, "漫画"), true);
  assert.deepEqual(manga.map((book) => book.id), ["a"]);
  assert.equal(pickDifferent(manga, "a").id, "a");

  const pool = excludeFinished(filterByKind(books, "全部"), false);
  for (let i = 0; i < 30; i += 1) {
    assert.notEqual(pickDifferent(pool, "b", Math.random).id, "b");
  }
});
