import assert from "node:assert/strict";
import test from "node:test";
import { matchesQuery } from "../public/js/search.js";

const book = { title: "Sample漫画", author: "Yamada" };

test("matches title and author without case or width", () => {
  assert.equal(matchesQuery(book, ""), true);
  assert.equal(matchesQuery(book, "  ｓａｍｐｌｅ "), true);
  assert.equal(matchesQuery(book, "YAMADA"), true);
  assert.equal(matchesQuery(book, "存在しない"), false);
});
