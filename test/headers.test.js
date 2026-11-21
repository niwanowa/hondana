import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
const csp = headers.match(/Content-Security-Policy:\s*(.+)/)[1];
const directive = (name) => csp.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `));

test("_headers sets CSP, nosniff and a referrer policy for every path", () => {
  assert.match(headers, /^\/\*\s*$/m);
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headers, /Referrer-Policy:\s*\S+/);
});

test("CSP is strict for scripts and data, but still loads https covers", () => {
  assert.equal(directive("default-src"), "default-src 'self'");
  assert.equal(directive("script-src"), "script-src 'self'");
  assert.equal(directive("connect-src"), "connect-src 'self'");
  assert.match(directive("img-src"), /'self'/);
  assert.match(directive("img-src"), /\bhttps:/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

test("the page needs no inline script or style that CSP would block", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /<style|\sstyle=/);
});
