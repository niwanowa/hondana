import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wranglerCommand } from "./wrangler-command.mjs";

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
const plan = wranglerCommand(file, { root });
if (!plan) {
  console.error("wrangler が見つかりません。先に npm install を実行してください。");
  process.exit(1);
}

// No shell: each argument reaches wrangler as-is.
const result = spawnSync(plan.command, plan.args, { cwd: root, stdio: "inherit", shell: false });
if (result.error) console.error(`wrangler を起動できませんでした: ${result.error.code ?? result.error.name}`);
process.exit(result.status ?? 1);
