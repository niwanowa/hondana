import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fileArg = process.argv[2];
if (!fileArg) {
  console.error("使い方: node scripts/upload-snapshot.mjs <snapshot.json>");
  process.exit(1);
}

const file = resolve(fileArg);
if (!existsSync(file)) {
  console.error(`ファイルが見つかりません: ${file}`);
  process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = resolve(root, "node_modules", "wrangler", "bin", "wrangler.js");
const command = existsSync(wranglerBin) ? process.execPath : "npx";
const args = existsSync(wranglerBin)
  ? [wranglerBin, "kv", "key", "put", "--binding", "BOOKSHELF", "snapshot", "--path", file, "--remote"]
  : ["wrangler", "kv", "key", "put", "--binding", "BOOKSHELF", "snapshot", "--path", file, "--remote"];

const result = spawnSync(command, args, {
  cwd: root,
  stdio: "inherit",
  shell: command === "npx" && process.platform === "win32",
});

process.exit(result.status ?? 1);
