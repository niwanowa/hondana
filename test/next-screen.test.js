import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../public/css/app.css", import.meta.url), "utf8");

test("the finished checkbox cannot be shown by display:flex", () => {
  assert.match(css, /\.check\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
});

test("the reroll cover stays within 45vh and the button sticks above the tab bar", () => {
  assert.match(css, /\.pick-card \.cover\.hero\s*\{[^}]*max-height:\s*45vh/);
  assert.match(css, /\.next-screen \.again\s*\{[^}]*position:\s*sticky/);
  assert.match(css, /\.next-screen \.again\s*\{[^}]*flex-shrink:\s*0/);
});
