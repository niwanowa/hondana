import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { describe } from "node:test";
import { pathToFileURL } from "node:url";

// Runs the deploy scripts in a throwaway clone. wrangler is a stand-in that
// records its call, and fetch is replaced before the script loads, so nothing
// here can reach Cloudflare.
const hasGit = spawnSync("git", ["--version"]).status === 0;
const repoRoot = new URL("..", import.meta.url);
const OLD_ID = "0a1b2c3d-1111-4222-8333-444455556666";
const LIVE_ID = "1a1b2c3d-1111-4222-8333-444455556666";
const NEW_ID = "2a1b2c3d-1111-4222-8333-444455556666";

function sh(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const FAKE_FETCH = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const base = process.env.FAKE_BASE;
globalThis.fetch = async (input, { method = "GET" } = {}) => {
  const url = new URL(input);
  appendFileSync(base + "/requests", method + " " + url.pathname + "\\n");
  const state = JSON.parse(readFileSync(base + "/state.json", "utf8"));
  if (url.hostname !== "api.cloudflare.com") {
    return new Response(null, { status: 302, headers: { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/x" } });
  }
  // After a rollback request, each read of the project takes the next entry of
  // state.rolledBack (the last one repeats).
  const log = readFileSync(base + "/requests", "utf8").trim().split("\\n");
  const posted = log.findIndex((line) => line.startsWith("POST "));
  if (posted >= 0 && method === "GET" && url.pathname.endsWith("/projects/hondana")) {
    const reads = log.slice(posted + 1).filter((line) => line.endsWith("/projects/hondana")).length;
    return Response.json({ success: true, result: state.rolledBack[Math.min(reads, state.rolledBack.length) - 1] });
  }
  const id = url.pathname.match(/\\/deployments\\/([^/]+)$/)?.[1];
  const result = url.pathname.endsWith("/deployments") ? [] : id ? state.deployments[id] : existsSync(base + "/wrangler-called") ? state.after : state.before;
  return Response.json({ success: true, result });
};
`;

function setup(t, { testBody = "" } = {}) {
  const base = mkdtempSync(join(tmpdir(), "hondana-deploy-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const origin = join(base, "origin.git");
  const work = join(base, "work");
  sh(base, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  sh(base, "clone", "--quiet", origin, work);
  for (const [k, v] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(work, "config", k, v);
  const put = (path, text) => {
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  for (const f of ["deploy.mjs", "check-prod.mjs", "rollback.mjs", "lib/deploy-rules.mjs", "lib/ops.mjs"]) {
    put(`scripts/${f}`, "");
    cpSync(new URL(`scripts/${f}`, repoRoot), join(work, "scripts", f));
  }
  put(".gitignore", "node_modules/\n");
  put("package.json", "{}\n");
  put("public/index.html", "x");
  put("functions/api.js", "export {};\n");
  put("wrangler.toml", "name = \"x\"\n");
  put("test/ok.test.mjs", `import test from "node:test"; test("ok", () => {${testBody}});\n`);
  put("node_modules/wrangler/bin/wrangler.js", `require("node:fs").writeFileSync(${JSON.stringify(join(base, "wrangler-called"))}, JSON.stringify({ args: process.argv.slice(2), files: require("node:fs").readdirSync(".").sort(), cwd: process.cwd() }));\n`);
  sh(work, "add", "-A");
  sh(work, "commit", "--quiet", "-m", "-init");
  sh(work, "push", "--quiet", "origin", "main");
  writeFileSync(join(base, "fake-fetch.mjs"), FAKE_FETCH);

  const sha = sh(work, "rev-parse", "HEAD");
  const settings = () => ({
    kv_namespaces: { BOOKSHELF: { namespace_id: "0".repeat(32) } },
    env_vars: { CF_ACCESS_TEAM_DOMAIN: { type: "plain_text", value: "x" }, CF_ACCESS_AUD: { type: "plain_text", value: "x" } },
  });
  const deployment = (id) => ({
    id, environment: "production", url: "https://live.example.pages.dev",
    latest_stage: { name: "deploy", status: "success" },
    deployment_trigger: { metadata: { commit_hash: sha, commit_dirty: false } },
    ...settings(),
  });
  const project = (id) => ({ production_branch: "main", subdomain: "example.pages.dev", deployment_configs: { production: settings() }, canonical_deployment: deployment(id) });
  const state = { before: project(LIVE_ID), after: project(NEW_ID), deployments: { [OLD_ID]: deployment(OLD_ID) } };

  const run = (script, args = [], { env: extra = {}, creds = true } = {}) => {
    writeFileSync(join(base, "state.json"), JSON.stringify(state));
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(npm_config_|CLOUDFLARE_|NODE_TEST_CONTEXT$|NODE_OPTIONS$)/i.test(key)) delete env[key];
    if (creds) Object.assign(env, { CLOUDFLARE_API_TOKEN: "test-token", CLOUDFLARE_ACCOUNT_ID: "test-account" });
    Object.assign(env, { FAKE_BASE: base, NODE_OPTIONS: `--import=${pathToFileURL(join(base, "fake-fetch.mjs")).href}` }, extra);
    return new Promise((done, failed) => {
      const child = spawn(process.execPath, [join(work, "scripts", script), ...args], { cwd: work, env });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; });
      child.stderr.setEncoding("utf8").on("data", (d) => { stderr += d; });
      child.on("error", failed).on("close", (status) => done({ status, stdout, stderr }));
    });
  };
  const called = () => existsSync(join(base, "wrangler-called"));
  const requests = () => (existsSync(join(base, "requests")) ? readFileSync(join(base, "requests"), "utf8") : "");
  return { base, work, sha, state, run, called, requests };
}


function assertStopped(ctx, r, pattern) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, pattern);
  assert.equal(ctx.called(), false, "wrangler must not run");
}

describe("deploy scripts in a throwaway clone", { skip: !hasGit, concurrency: 4 }, () => {
  test("a real deploy exports only the deploy paths and pins the commit", async (t) => {
    const ctx = setup(t);
    const r = await ctx.run("deploy.mjs");
    assert.equal(r.status, 0, r.stderr);
    const call = JSON.parse(readFileSync(join(ctx.base, "wrangler-called"), "utf8"));
    assert.deepEqual(call.files, ["functions", "package.json", "public"]);
    assert.deepEqual(call.args, ["pages", "deploy", "public", "--project-name", "hondana", "--branch", "main", "--commit-hash", ctx.sha, "--commit-message=-init", "--commit-dirty=false"]);
    assert.equal(existsSync(call.cwd), false, "the temporary folder is removed");
    assert.match(r.stdout, new RegExp(`戻すとき: npm run rollback -- ${LIVE_ID} --yes`));
  });

  test("no spelling of dry-run reaches wrangler", async (t) => {
    const ctx = setup(t);
    for (const arg of ["dry-run", "-dry-run", "-n", "-h", "--force", "--dry-run=true"]) {
      assertStopped(ctx, await ctx.run("deploy.mjs", [arg]), /知らないオプションです|余分な引数です/);
    }
    assert.equal(ctx.requests(), "");
    for (const [args, env] of [[["--dry-run"], {}], [[], { npm_config_dry_run: "true" }], [[], { npm_config_dryrun: "true" }]]) {
      const r = await ctx.run("deploy.mjs", args, { env });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /dry-run なので上げていません/);
      assert.equal(ctx.called(), false);
    }
  });

  test("deploy stops on uncommitted changes", async (t) => {
    const ctx = setup(t);
    writeFileSync(join(ctx.work, "notes.txt"), "x");
    assertStopped(ctx, await ctx.run("deploy.mjs"), /未コミットの変更があります（1 件）/);
    rmSync(join(ctx.work, "notes.txt"));
    writeFileSync(join(ctx.work, "public", "index.html"), "y");
    assertStopped(ctx, await ctx.run("deploy.mjs"), /未コミットの変更があります（1 件）/);
  });

  test("deploy stops when HEAD is ahead of or behind origin/main", async (t) => {
    const ctx = setup(t);
    sh(ctx.work, "commit", "--quiet", "--allow-empty", "-m", "local only");
    assertStopped(ctx, await ctx.run("deploy.mjs"), /と違います/);
    sh(ctx.work, "push", "--quiet", "origin", "main");
    sh(ctx.work, "reset", "--quiet", "--hard", "HEAD~1");
    // The fetch must update origin/main even without a refspec for it.
    sh(ctx.work, "config", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
    sh(ctx.work, "update-ref", "refs/remotes/origin/main", "HEAD");
    assertStopped(ctx, await ctx.run("deploy.mjs"), /と違います/);
  });

  test("deploy stops when tests fail or credentials are missing", async (t) => {
    const failing = setup(t, { testBody: "throw new Error()" });
    assertStopped(failing, await failing.run("deploy.mjs"), /テストが通りませんでした/);
    const ctx = setup(t);
    assertStopped(ctx, await ctx.run("deploy.mjs", [], { creds: false }), /CLOUDFLARE_API_TOKEN/);
  });

  test("deploy stops when the production branch is not main", async (t) => {
    const ctx = setup(t);
    ctx.state.before.production_branch = "production";
    assertStopped(ctx, await ctx.run("deploy.mjs"), /本番ブランチが main ではありません/);
  });

  test("an untraceable live version needs the explicit option", async (t) => {
    const ctx = setup(t);
    ctx.state.before.canonical_deployment.deployment_trigger.metadata = { commit_dirty: true };
    assertStopped(ctx, await ctx.run("deploy.mjs"), /--allow-unknown-production/);
    const r = await ctx.run("deploy.mjs", ["--allow-unknown-production"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(ctx.called(), true);
  });

  test("a live commit outside main stops even with the option", async (t) => {
    const ctx = setup(t);
    ctx.state.before.canonical_deployment.deployment_trigger.metadata.commit_hash = "a".repeat(40);
    assertStopped(ctx, await ctx.run("deploy.mjs", ["--allow-unknown-production"]), /含まれていません/);
  });

  test("deploy fails when production did not move to the commit", async (t) => {
    const ctx = setup(t);
    ctx.state.after.canonical_deployment.deployment_trigger.metadata.commit_hash = "a".repeat(40);
    const r = await ctx.run("deploy.mjs");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /確かめられません/);
    assert.match(r.stdout, /戻すとき:/);

    // Same commit again, but the live deployment stayed the old one.
    ctx.state.after = ctx.state.before;
    rmSync(join(ctx.base, "wrangler-called"));
    assert.equal((await ctx.run("deploy.mjs")).status, 1);
  });

  test("check:prod passes only when everything is present", async (t) => {
    const ctx = setup(t);
    const ok = await ctx.run("check-prod.mjs");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.doesNotMatch(ok.stdout + ok.stderr, /0{32}|cloudflareaccess|test-token|test-account/);
    assert.equal((await ctx.run("check-prod.mjs", ["x"])).status, 1);

    const good = JSON.stringify(ctx.state.before);
    const cases = [
      [(p) => delete p.subdomain, /NG +本番のホスト名を/],
      [(p) => delete p.canonical_deployment.url, /NG +デプロイ固有の URLを/],
      [(p) => { p.canonical_deployment.latest_stage.name = "build"; }, /NG +本番のデプロイが成功/],
      [(p) => { p.canonical_deployment.deployment_trigger.metadata.commit_dirty = true; }, /NG +未コミットの変更/],
      [(p) => { p.deployment_configs.production.kv_namespaces.BOOKSHELF.namespace_id = "REPLACE_WITH_KV_NAMESPACE_ID"; }, /NG +本番の設定に KV/],
      [(p) => delete p.canonical_deployment.env_vars.CF_ACCESS_AUD, /NG +今の本番デプロイに CF_ACCESS_AUD/],
    ];
    for (const [damage, pattern] of cases) {
      ctx.state.before = JSON.parse(good);
      damage(ctx.state.before);
      const r = await ctx.run("check-prod.mjs");
      assert.equal(r.status, 1, String(pattern));
      assert.match(r.stdout, pattern);
    }
  });

  test("rollback sends a request only with a valid id and --yes", async (t) => {
    const ctx = setup(t);
    assert.equal((await ctx.run("rollback.mjs", [OLD_ID])).status, 0);
    for (const args of [["--yes"], [OLD_ID, "-yes"], [OLD_ID, "yes"], [OLD_ID.slice(0, 8), "--yes"], [OLD_ID, "--yes", "--dry-run"]]) {
      assert.equal((await ctx.run("rollback.mjs", args)).status, 1, args.join(" "));
    }
    assert.equal((await ctx.run("rollback.mjs", [OLD_ID, "--yes"], { env: { npm_config_dry_run: "true" } })).status, 1);
    assert.doesNotMatch(ctx.requests(), /POST/);

    // Every deployment here has the same commit. The switch shows on the second read.
    ctx.state.rolledBack = [ctx.state.before, { ...ctx.state.before, canonical_deployment: ctx.state.deployments[OLD_ID] }];
    const r = await ctx.run("rollback.mjs", [OLD_ID, "--yes"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`今の本番: ${OLD_ID}`));
    assert.deepEqual(ctx.requests().match(/^POST .*$/gm)?.map((l) => l.split("/projects/")[1]), [`hondana/deployments/${OLD_ID}/rollback`]);
  });

  test("rollback fails while the old deployment stays live, even with the same commit", async (t) => {
    const ctx = setup(t);
    ctx.state.rolledBack = [ctx.state.before];
    const r = await ctx.run("rollback.mjs", [OLD_ID, "--yes"]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /確かめられません/);
  });

  test("rollback fails when the new live deployment is not finished", async (t) => {
    const ctx = setup(t);
    const unfinished = { ...ctx.state.deployments[OLD_ID], latest_stage: { name: "deploy", status: "active" } };
    ctx.state.rolledBack = [{ ...ctx.state.before, canonical_deployment: unfinished }];
    const r = await ctx.run("rollback.mjs", [OLD_ID, "--yes"]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /確かめられません/);
  });
});

test("the deploy scripts never spawn through a shell", () => {
  for (const f of ["scripts/deploy.mjs", "scripts/lib/ops.mjs"]) {
    const source = readFileSync(new URL(f, repoRoot), "utf8");
    assert.doesNotMatch(source, /shell:\s*(true|process|command)/);
    assert.match(source, /shell:\s*false/);
  }
});
