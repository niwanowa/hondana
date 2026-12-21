import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_NAME, PRODUCTION_BRANCH, REMOTE_REF } from "./deploy-rules.mjs";

// Side-effecting helpers for the deploy scripts: git, wrangler and the
// Cloudflare API. Credentials come only from the environment.

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Prints the reason and sets a failing exit code. Scripts throw Errors and
// call this once at the top, so cleanup in finally blocks always runs.
export function reportStop(error) {
  console.error(`停止: ${error?.message ?? error}`);
  process.exitCode = 1;
}

// Runs git without a shell. Returns stdout (string, or Buffer with raw: true).
export function git(args, { raw = false, allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd: ROOT, shell: false, encoding: raw ? "buffer" : "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    if (allowFail) return null;
    const detail = result.error ? result.error.code ?? result.error.name : String(result.stderr ?? "").trim();
    throw new Error(`git ${args[0]} に失敗しました: ${detail}`);
  }
  return raw ? result.stdout : result.stdout.trim();
}

// Updates origin/main even in a clone whose refspec does not include main.
export function fetchMain() {
  git(["fetch", "--quiet", "origin", `+refs/heads/${PRODUCTION_BRANCH}:refs/remotes/${REMOTE_REF}`]);
  return git(["rev-parse", "--verify", `refs/remotes/${REMOTE_REF}^{commit}`]);
}

export function localWrangler() {
  const path = resolve(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  return existsSync(path) ? path : null;
}

export function credentials() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  return token && account ? { token, account } : null;
}

async function call(creds, method, path) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.account)}/pages/projects/${encodeURIComponent(PROJECT_NAME)}${path}`;
  let response;
  try {
    response = await fetch(url, { method, headers: { Authorization: `Bearer ${creds.token}` }, signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new Error(`Cloudflare API に届きませんでした: ${error.name}`);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) {
    const codes = (body?.errors ?? []).map((e) => `${e.code} ${e.message}`).join("; ");
    throw new Error(`Cloudflare API ${method} ${path || "/"} が失敗しました: HTTP ${response.status} ${codes}`);
  }
  return body.result;
}

// Read-only.
export const getProject = (creds) => call(creds, "GET", "");
export const getDeployment = (creds, id) => call(creds, "GET", `/deployments/${encodeURIComponent(id)}`);
export async function listProductionDeployments(creds, perPage = 5) {
  return call(creds, "GET", `/deployments?env=production&per_page=${perPage}`);
}

// Changes production. Only scripts/rollback.mjs calls this, after --yes.
export const rollbackTo = (creds, id) => call(creds, "POST", `/deployments/${encodeURIComponent(id)}/rollback`);
