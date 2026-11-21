import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing rule ${selector}`);
  return match[2];
}

function px(value) {
  return Number(String(value).replace("px", ""));
}

test("the finished checkbox cannot be shown by display:flex", () => {
  assert.match(css, /\.check\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
});

test("もう1回 sits below the stage, never over it", () => {
  const again = rule(".next-screen .again");
  assert.match(again, /flex-shrink:\s*0/);
  const stage = rule(".next-screen #pick-stage");
  assert.match(stage, /display:\s*flex/);
  assert.match(stage, /min-height:\s*0/);
  assert.match(app, /main\.append\(chips, checkLabel, stage, again\)/);
});

test("only the cover shrinks, so the store link stays above もう1回", () => {
  const card = rule(".pick-card");
  assert.match(card, /display:\s*flex/);
  assert.match(card, /flex-direction:\s*column/);
  assert.match(card, /min-height:\s*0/);
  assert.match(rule(".pick-card > *"), /flex:\s*none/);
  const cover = rule(".pick-card > .cover.hero");
  assert.match(cover, /flex:\s*1 1 0/);
  assert.match(cover, /max-height:\s*42vh/);
  assert.match(rule(".pick-card > .cover.hero img"), /object-fit:\s*contain/);
  assert.match(rule(".pick-card h2"), /-webkit-line-clamp:\s*2/);
  assert.match(rule(".pick-card .chips"), /flex-wrap:\s*nowrap/);
});

// Rough worst-case budget: chrome and fixed parts of #/next with a two-line
// title, chips, the store link and the 読了 checkbox, against the viewport.
test("fixed parts plus the minimum cover fit in 390x844 and 1280x800", () => {
  const tabbar = 72;
  const appPadding = 18 + 8;
  const header = 15 + 2 + 36 + 14;
  const kinds = 38 + 14;
  const check = 44 + 14;
  const again = px(rule(".primary").match(/min-height:\s*(\d+px)/)[1]) + 8;
  const coverMin = px(rule(".pick-card > .cover.hero").match(/min-height:\s*(\d+px)/)[1]) + 8;
  const title = 2 * 1.4 * 16 * 1.25;
  const authorMeta = 2 * (4 + 24);
  const chips = 8 + 26;
  const link = px(rule(".store-link").match(/min-height:\s*(\d+px)/)[1]) + 10;
  const card = coverMin + title + authorMeta + chips + link + 4;
  for (const [, height] of [[390, 844], [1280, 800]]) {
    const stage = height - tabbar - appPadding - header - kinds - check - again;
    assert.ok(card <= stage, `card ${card}px must fit in stage ${stage}px at height ${height}`);
  }
});

test("the detail sheet is a modal <dialog> so focus stays inside", () => {
  assert.match(app, /document\.createElement\("dialog"\)/);
  assert.match(app, /\.showModal\(\)/);
  assert.match(app, /addEventListener\("cancel"/);
});

test("an auth failure reloads the page so Access can log in again", () => {
  assert.match(app, /redirect:\s*"manual"/);
  assert.match(app, /location\.reload\(\)/);
});
