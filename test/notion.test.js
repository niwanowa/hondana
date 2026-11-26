import assert from "node:assert/strict";
import test from "node:test";
import { mapNotionPage } from "../functions/_lib/notion.js";

function rich(text) {
  return [{ plain_text: text }];
}

function basePage(overrides = {}) {
  return {
    id: "page-1",
    cover: null,
    properties: {
      作品名: { type: "title", title: rich("星の本棚") },
      作者: { type: "rich_text", rich_text: rich("架空 太郎") },
      種類: { type: "select", select: { name: "漫画" } },
      ジャンル: { type: "select", select: { name: "ファンタジー" } },
      アカウント: { type: "multi_select", multi_select: [{ name: "アカウントA" }, { name: "アカウントB" }] },
      ストア: { type: "multi_select", multi_select: [{ name: "DMM" }] },
      状態: { type: "multi_select", multi_select: [{ name: "未購入続刊あり" }, { name: "完結" }] },
      持っている巻: { type: "rich_text", rich_text: [{ plain_text: "1" }, { plain_text: "〜3巻" }] },
      表紙URL: { type: "url", url: "https://example.com/cover.jpg" },
      作品URL: { type: "url", url: "https://example.com/work" },
      成人向け: { type: "checkbox", checkbox: true },
    },
    ...overrides,
  };
}

test("maps a Notion page onto the book shape", () => {
  assert.deepEqual(mapNotionPage(basePage()), {
    id: "page-1",
    title: "星の本棚",
    author: "架空 太郎",
    kind: "漫画",
    genre: "ファンタジー",
    accounts: ["アカウントA", "アカウントB"],
    stores: ["DMM"],
    status: ["未購入続刊あり", "完結"],
    volumes: "1〜3巻",
    cover: "https://example.com/cover.jpg",
    url: "https://example.com/work",
    adult: true,
  });
});

test("prefers 表紙URL, then the first 表紙 file, then the page cover", () => {
  const withUrl = basePage();
  withUrl.properties["表紙"] = {
    type: "files",
    files: [{ type: "external", external: { url: "https://example.com/file.jpg" } }],
  };
  withUrl.cover = { type: "external", external: { url: "https://example.com/page.jpg" } };
  assert.equal(mapNotionPage(withUrl).cover, "https://example.com/cover.jpg");

  const blankUrl = basePage();
  blankUrl.properties["表紙URL"] = { type: "url", url: "  " };
  blankUrl.properties["表紙"] = {
    type: "files",
    files: [
      { type: "external", external: { url: "" } },
      { type: "file", file: { url: "https://example.com/uploaded.jpg" } },
    ],
  };
  blankUrl.cover = { type: "external", external: { url: "https://example.com/page.jpg" } };
  assert.equal(mapNotionPage(blankUrl).cover, "https://example.com/uploaded.jpg");

  const pageCover = basePage();
  pageCover.properties["表紙URL"] = { type: "url", url: null };
  pageCover.cover = { type: "file", file: { url: "https://example.com/page-file.jpg" } };
  assert.equal(mapNotionPage(pageCover).cover, "https://example.com/page-file.jpg");
});

test("uses empty values when properties are missing", () => {
  assert.deepEqual(mapNotionPage({ id: "bare" }), {
    id: "bare",
    title: "",
    author: "",
    kind: "",
    genre: "",
    accounts: [],
    stores: [],
    status: [],
    volumes: "",
    cover: "",
    url: "",
    adult: false,
  });
});

test("drops empty multi-select names and ignores a false checkbox", () => {
  const page = basePage();
  page.properties["アカウント"] = {
    type: "multi_select",
    multi_select: [{ name: "アカウントA" }, { name: "" }, {}, { name: "アカウントB" }],
  };
  page.properties["成人向け"] = { type: "checkbox", checkbox: false };
  page.properties["種類"] = { type: "select", select: null };
  const book = mapNotionPage(page);
  assert.deepEqual(book.accounts, ["アカウントA", "アカウントB"]);
  assert.equal(book.adult, false);
  assert.equal(book.kind, "");
});
