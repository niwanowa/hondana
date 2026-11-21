import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Builds the command that runs `wrangler kv key put` without a shell, so a
// file path with spaces or shell characters is passed as one argument.
//
// Order: the project's wrangler, then npm's npx-cli.js next to this Node,
// then a plain `npx` on PATH (POSIX only; Windows .cmd files need a shell).
export function wranglerCommand(file, { root, execPath = process.execPath, platform = process.platform, exists = existsSync } = {}) {
  const wranglerArgs = ["kv", "key", "put", "--binding", "BOOKSHELF", "snapshot", "--path", file, "--remote"];
  const local = resolve(root, "node_modules", "wrangler", "bin", "wrangler.js");
  if (exists(local)) return { command: execPath, args: [local, ...wranglerArgs] };

  const npxCli = join(dirname(execPath), "node_modules", "npm", "bin", "npx-cli.js");
  if (exists(npxCli)) return { command: execPath, args: [npxCli, "--yes", "wrangler", ...wranglerArgs] };

  if (platform === "win32") return null;
  return { command: "npx", args: ["--yes", "wrangler", ...wranglerArgs] };
}
