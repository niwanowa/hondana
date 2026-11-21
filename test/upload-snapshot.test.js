import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { wranglerCommand } from "../scripts/wrangler-command.mjs";

const root = resolve("/repo");
const execPath = resolve("/node/node.exe");
const file = resolve("/tmp/my shelf & co/snap.json");
const local = resolve(root, "node_modules", "wrangler", "bin", "wrangler.js");
const npxCli = join(dirname(execPath), "node_modules", "npm", "bin", "npx-cli.js");
const tail = ["kv", "key", "put", "--binding", "BOOKSHELF", "snapshot", "--path", file, "--remote"];

test("prefers the project's wrangler and passes the path as one argument", () => {
  const plan = wranglerCommand(file, { root, execPath, platform: "win32", exists: (p) => p === local });
  assert.deepEqual(plan, { command: execPath, args: [local, ...tail] });
});

test("on Windows falls back to npx-cli.js through node, never npx.cmd", () => {
  const plan = wranglerCommand(file, { root, execPath, platform: "win32", exists: (p) => p === npxCli });
  assert.deepEqual(plan, { command: execPath, args: [npxCli, "--yes", "wrangler", ...tail] });
  assert.equal(wranglerCommand(file, { root, execPath, platform: "win32", exists: () => false }), null);
});

test("on POSIX may use npx from PATH", () => {
  const plan = wranglerCommand(file, { root, execPath, platform: "linux", exists: () => false });
  assert.equal(plan.command, "npx");
});

test("the upload script never spawns through a shell", () => {
  const source = readFileSync(new URL("../scripts/upload-snapshot.mjs", import.meta.url), "utf8");
  assert.match(source, /shell:\s*false/);
  assert.doesNotMatch(source, /shell:\s*(true|command|process)/);
});
