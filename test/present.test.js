import assert from "node:assert/strict";
import test from "node:test";
import { presentBook } from "../functions/_lib/present.js";
import { volumeCount } from "../functions/_lib/volumes.js";

test("volumeCount matches the shelf's free-text forms", () => {
  assert.equal(volumeCount("1〜15巻"), 15);
  assert.equal(volumeCount("1-12"), 12);
  assert.equal(volumeCount("20巻"), 1);
  assert.equal(volumeCount("1、2、2.5、3巻"), 4);
  assert.equal(volumeCount("全5冊"), 5);
  assert.equal(volumeCount(""), null);
  assert.equal(volumeCount("上巻"), null);
  assert.equal(volumeCount("第2版"), null);
});

const dmm = {
  account: "アカウントA",
  volumes: "",
  url: "https://book.dmm.com/product/1/",
  cover: "https://ebook-assets.dmm.com/a.jpg",
  stores: ["DMMブックス"],
};
const kindle = {
  account: "アカウントB",
  volumes: "1〜15巻",
  url: "https://www.amazon.co.jp/dp/B000TEST01",
  cover: "https://m.media-amazon.com/images/P/B000TEST01.01.LZZZZZZZ.jpg",
  stores: ["Kindle"],
};

function merged(holdings, extra = {}) {
  return {
    id: "work-1",
    title: "架空の作品",
    accounts: ["アカウントA", "アカウントB"],
    stores: ["DMMブックス", "Kindle"],
    volumes: "1〜15巻",
    url: dmm.url,
    cover: dmm.cover,
    finishedOn: null,
    holdings,
    ...extra,
  };
}

test("a known volume list beats a blank holding, and the link follows it", () => {
  const book = presentBook(merged([dmm, kindle]));
  assert.deepEqual(book.accounts, ["アカウントB"]);
  assert.equal(book.volumes, "1〜15巻");
  assert.equal(book.url, kindle.url);
  assert.equal(book.cover, kindle.cover);
  assert.deepEqual(book.stores, ["Kindle"]);
  assert.equal(book.finishedOn, null);
  assert.equal(book.id, "work-1");
  assert.equal("holdings" in book, false);
});

test("a single volume number still beats a blank account", () => {
  const book = presentBook(merged([
    dmm,
    { ...kindle, volumes: "20巻", url: "https://www.amazon.co.jp/dp/B000TEST20" },
  ]));
  assert.deepEqual(book.accounts, ["アカウントB"]);
  assert.equal(book.volumes, "20巻");
  assert.equal(book.url, "https://www.amazon.co.jp/dp/B000TEST20");
});

test("equal readable counts keep every tied account and the current link", () => {
  const other = { ...kindle, volumes: "1〜3巻", url: "https://www.amazon.co.jp/dp/B000TIE001" };
  const dmmTied = { ...dmm, volumes: "1-3" };
  const book = presentBook(merged([dmmTied, other], { volumes: "1〜3巻", url: dmm.url }));
  assert.deepEqual(book.accounts, ["アカウントA", "アカウントB"]);
  assert.equal(book.url, dmm.url);
  assert.equal(book.volumes, "1-3");
});

test("two unreadable holdings leave the row as it is", () => {
  const book = presentBook(merged([
    { ...dmm, account: "アカウントC" },
    { ...dmm, account: "アカウントD", url: "https://book.dmm.com/product/2/" },
  ], {
    accounts: ["アカウントC", "アカウントD"],
    stores: ["DMMブックス"],
    volumes: "",
    url: "https://book.dmm.com/product/1/",
  }));
  assert.deepEqual(book.accounts, ["アカウントC", "アカウントD"]);
  assert.equal(book.url, "https://book.dmm.com/product/1/");
  assert.equal(book.volumes, "");
});

test("a row without holdings is unchanged", () => {
  const book = { id: "only", accounts: ["アカウントB"], volumes: "1巻", url: "https://www.amazon.co.jp/dp/B000ONLY01" };
  assert.deepEqual(presentBook(book), book);
});
