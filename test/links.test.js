import assert from "node:assert/strict";
import test from "node:test";
import { safeImageSrc, safeLink, storeLinkLabel } from "../public/js/links.js";
import { failureKind } from "../public/js/load.js";

test("covers allow https and local paths only", () => {
  assert.equal(safeImageSrc("https://ebook-assets.dmm.com/a.jpg"), "https://ebook-assets.dmm.com/a.jpg");
  assert.equal(safeImageSrc("/placeholder.svg"), "/placeholder.svg");
  for (const bad of ["http://ebook-assets.dmm.com/a.jpg", "javascript:alert(1)", "data:image/png;base64,AA", "//evil.example/a.jpg", "", null, "not a url"]) {
    assert.equal(safeImageSrc(bad), "/placeholder.svg", String(bad));
  }
});

test("links allow http(s) only", () => {
  assert.equal(safeLink("javascript:alert(1)"), "");
  assert.equal(safeLink("https://book.dmm.com/x/"), "https://book.dmm.com/x/");
});

test("the store link label follows the link host, then the stores", () => {
  assert.equal(storeLinkLabel({ stores: [] }, "https://book.dmm.com/product/1/"), "DMMで開く");
  assert.equal(storeLinkLabel({ stores: ["DMM"] }, "https://www.amazon.co.jp/dp/X"), "Kindleで開く");
  assert.equal(storeLinkLabel({ stores: ["Kindle"] }, "https://example.com/book"), "Kindleで開く");
  assert.equal(storeLinkLabel({ stores: ["DMMブックス"] }, "https://example.com/book"), "DMMで開く");
  assert.equal(storeLinkLabel({ stores: ["DMM", "Kindle"] }, "https://example.com/book"), "ストアで開く");
  assert.equal(storeLinkLabel({ stores: ["BOOK☆WALKER"] }, "https://example.com/book"), "ストアで開く");
  assert.equal(storeLinkLabel({}, "https://notdmm.com.evil.example/"), "ストアで開く");
});

test("the store link label reads its stores from the config table", () => {
  const table = [{ label: "架空書店", hostPattern: /(^|\.)books\.example$/, namePattern: /架空/ }];
  assert.equal(storeLinkLabel({ stores: [] }, "https://shop.books.example/1", table), "架空書店で開く");
  assert.equal(storeLinkLabel({ stores: ["架空ブックス"] }, "https://example.com/book", table), "架空書店で開く");
  assert.equal(storeLinkLabel({ stores: ["Kindle"] }, "https://book.dmm.com/product/1/", table), "ストアで開く");
});

test("failed loads that mean an expired Access session ask for a page reload", () => {
  const headers = (type) => new Headers({ "Content-Type": type });
  assert.equal(failureKind({ status: 401, headers: headers("application/json") }), "auth");
  assert.equal(failureKind({ status: 0, type: "opaqueredirect", headers: headers("") }), "auth");
  assert.equal(failureKind({ status: 302, headers: headers("") }), "auth");
  assert.equal(failureKind({ status: 200, ok: true, headers: headers("text/html") }), "auth");
  assert.equal(failureKind({ status: 503, headers: headers("application/json") }), "server");
  assert.equal(failureKind(null), "network");
});
