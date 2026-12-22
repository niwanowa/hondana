import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Pure checks used by scripts/deploy.mjs, scripts/check-prod.mjs and
// scripts/rollback.mjs. Nothing here touches git, the network or Cloudflare.

export const PROJECT_NAME = "hondana";
export const PRODUCTION_BRANCH = "main";
export const REMOTE_REF = "origin/main";

// Only these paths of the commit are uploaded. wrangler.toml is left out on
// purpose: the production KV binding and variables live in the dashboard, and
// a wrangler.toml would replace them with the placeholder KV id.
export const DEPLOY_PATHS = ["public", "functions", "package.json"];

const SHA = /^[0-9a-f]{40}$/;
const DEPLOYMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// status: output of `git status --porcelain` (untracked files count as changes).
// Returns a list of reasons to stop; empty means the tree may be deployed.
export function gitStateProblems({ status, head, remoteHead }) {
  const problems = [];
  const changed = String(status ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  if (changed.length) problems.push(`未コミットの変更があります（${changed.length} 件）。コミットするか片付けてから実行してください。`);
  if (!SHA.test(head ?? "")) problems.push("HEAD のコミットを読めませんでした。");
  if (!SHA.test(remoteHead ?? "")) problems.push(`${REMOTE_REF} のコミットを読めませんでした。git fetch origin を確かめてください。`);
  if (SHA.test(head ?? "") && SHA.test(remoteHead ?? "") && head !== remoteHead) {
    problems.push(`HEAD (${head.slice(0, 7)}) が ${REMOTE_REF} (${remoteHead.slice(0, 7)}) と違います。${REMOTE_REF} の先端を checkout してから実行してください。`);
  }
  return problems;
}

// Parses `git ls-tree -r -z <sha> -- <paths>` into regular files.
// Anything that is not a plain blob (symlink, submodule) stops the deploy.
export function parseLsTree(output) {
  const files = [];
  for (const record of String(output).split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error(`ls-tree の行を読めません: ${record}`);
    const [mode, type, object] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new Error(`通常のファイルではないものは書き出しません: ${path} (${mode} ${type})`);
    }
    if (/[\\:]/.test(path) || path.split("/").some((part) => part === ".." || part === "" || part === ".")) {
      throw new Error(`書き出せないパスです: ${path}`);
    }
    files.push({ path, object });
  }
  return files;
}

// Every top-level deploy path must be present in the commit.
export function missingDeployPaths(files, paths = DEPLOY_PATHS) {
  return paths.filter((p) => !files.some((f) => f.path === p || f.path.startsWith(`${p}/`)));
}

// The last one is wrangler's redirect file, which points at another config.
const CONFIG_NAMES = ["wrangler.toml", "wrangler.json", "wrangler.jsonc", join(".wrangler", "deploy", "config.json")];

// Wrangler looks for these in the working directory and every parent.
// Returns the first config file found from dir upward, or null.
export function findWranglerConfig(dir, exists = existsSync) {
  let current = resolve(dir);
  for (;;) {
    for (const name of CONFIG_NAMES) {
      const candidate = join(current, name);
      if (exists(candidate)) return candidate;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function deployArgs({ wranglerJs, sha, message, project = PROJECT_NAME, branch = PRODUCTION_BRANCH }) {
  if (!SHA.test(sha ?? "")) throw new Error("コミット SHA が正しくありません。");
  return [
    wranglerJs, "pages", "deploy", "public",
    "--project-name", project,
    "--branch", branch,
    "--commit-hash", sha,
    // One argument, so a subject starting with "-" is not read as an option.
    `--commit-message=${String(message ?? "").split(/\r?\n/)[0] || sha}`,
    "--commit-dirty=false",
  ];
}

export function isDeploymentId(value) {
  return DEPLOYMENT_ID.test(String(value ?? ""));
}

// An unauthenticated request must be sent to the Access login page.
export function isAccessLoginRedirect(status, location) {
  if (![301, 302, 303, 307, 308].includes(status) || !location) return false;
  let url;
  try {
    url = new URL(location);
  } catch {
    return false;
  }
  return url.protocol === "https:"
    && url.hostname.endsWith(".cloudflareaccess.com")
    && url.pathname.startsWith("/cdn-cgi/access/login");
}

// Short, secret-free description of a Pages deployment object from the API.
export function describeDeployment(d) {
  if (!d || typeof d !== "object") return "（なし）";
  const meta = d.deployment_trigger?.metadata ?? {};
  const commit = meta.commit_hash ? meta.commit_hash.slice(0, 7) : "コミット不明";
  const dirty = meta.commit_dirty ? "（未コミットの変更を含む）" : "";
  const stage = [d.latest_stage?.name, d.latest_stage?.status].filter(Boolean).join(" ");
  return `${d.id} ${d.environment ?? ""} ${commit}${dirty} ${stage} ${d.created_on ?? ""}`.replace(/\s+/g, " ").trim();
}

export function deploymentCommit(d) {
  return d?.deployment_trigger?.metadata?.commit_hash ?? null;
}

// Same condition wrangler uses: an earlier stage may also say "success".
export function isDeployed(d) {
  return d?.latest_stage?.name === "deploy" && d?.latest_stage?.status === "success";
}

// True when the live version cannot be traced to a commit, so overwriting it
// could lose changes that are not in main.
export function isUntraceable(d) {
  return !deploymentCommit(d) || d.deployment_trigger.metadata.commit_dirty === true;
}

// Checks the settings of a project environment or a deployment. Returns
// [ok, label] pairs; labels never contain a value.
export function settingsChecks(settings, where) {
  const kv = settings?.kv_namespaces?.BOOKSHELF?.namespace_id;
  const checks = [[/^[0-9a-f]{32}$/.test(kv ?? ""), `${where}に KV バインディング BOOKSHELF があり、仮の値ではない`]];
  for (const name of ["CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD"]) {
    const item = settings?.env_vars?.[name];
    // The API returns secrets with an empty value, so only their presence counts.
    checks.push([Boolean(item && (item.type === "secret_text" || item.value)), `${where}に ${name} がある`]);
  }
  return checks;
}

// Rollback target must be an existing, successful production deployment that
// is not already live.
export function rollbackProblems(target, current) {
  const problems = [];
  if (!target) return ["そのデプロイが見つかりません。"];
  if (target.environment !== "production") problems.push(`production のデプロイではありません（${target.environment}）。`);
  if (!isDeployed(target)) problems.push(`成功したデプロイではありません（${target.latest_stage?.name} ${target.latest_stage?.status}）。`);
  if (current && current.id === target.id) problems.push("そのデプロイはすでに本番です。");
  return problems;
}

// Anything not listed stops the script: a mistyped --dry-run must never turn
// into a real deploy.
export function parseArgs(argv, { allowed = [], maxPositional = 0 } = {}) {
  const flags = new Set();
  const positional = [];
  for (const arg of argv) {
    if (allowed.some((name) => arg === `--${name}`)) flags.add(arg.slice(2));
    else if (arg.startsWith("-")) throw new Error(`知らないオプションです: ${arg}`);
    else positional.push(arg);
  }
  if (positional.length > maxPositional) throw new Error(`余分な引数です: ${positional.slice(maxPositional).join(" ")}`);
  return { flags, positional };
}

// `npm run deploy --dry-run` (without the extra --) never reaches argv: npm
// keeps the option and only sets npm_config_dry_run. A typo such as --dryrun
// becomes npm_config_dryrun, so every name containing "dry" counts.
export function npmDryRun(env) {
  return Object.entries(env).some(([key, value]) => /^npm_config_.*dry/i.test(key) && value && value !== "false");
}
