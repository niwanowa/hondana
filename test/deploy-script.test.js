import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Runs scripts/deploy.mjs in a throwaway clone. Every case here stops before
// the tests, the Cloudflare API or wrangler would run, so nothing is uploaded.
const hasGit = spawnSync("git", ["--version"]).status === 0;
const repoRoot = new URL("..", import.meta.url);

function sh(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function setup() {
  const base = mkdtempSync(join(tmpdir(), "hondana-deploy-test-"));
  const origin = join(base, "origin.git");
  const work = join(base, "work");
  sh(base, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  sh(base, "clone", "--quiet", origin, work);
  for (const [k, v] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(work, "config", k, v);
  mkdirSync(join(work, "scripts", "lib"), { recursive: true });
  for (const f of ["scripts/deploy.mjs", "scripts/lib/deploy-rules.mjs", "scripts/lib/ops.mjs"]) {
    cpSync(new URL(f, repoRoot), join(work, ...f.split("/")));
  }
  writeFileSync(join(work, ".gitignore"), "node_modules/\n");
  // A stand-in wrangler that records any call; it must never run in these cases.
  mkdirSync(join(work, "node_modules", "wrangler", "bin"), { recursive: true });
  writeFileSync(join(work, "node_modules", "wrangler", "bin", "wrangler.js"), `require("node:fs").writeFileSync(${JSON.stringify(join(base, "wrangler-called"))}, "x");\n`);
  sh(work, "add", "-A");
  sh(work, "commit", "--quiet", "-m", "init");
  sh(work, "push", "--quiet", "origin", "main");
  return { base, work };
}

function deploy(work, ...args) {
  const env = { ...process.env };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  return spawnSync(process.execPath, [join(work, "scripts", "deploy.mjs"), ...args], { cwd: work, encoding: "utf8", env });
}

function assertNotCalled(base) {
  assert.throws(() => readFileSync(join(base, "wrangler-called")), { code: "ENOENT" });
}

test("deploy stops on an untracked file", { skip: !hasGit }, () => {
  const { base, work } = setup();
  try {
    writeFileSync(join(work, "notes.txt"), "x");
    const r = deploy(work, "--dry-run");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /未コミットの変更があります（1 件）/);
    assert.doesNotMatch(r.stdout, /テストを実行します/);
    assertNotCalled(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("deploy stops on a modified tracked file", { skip: !hasGit }, () => {
  const { base, work } = setup();
  try {
    writeFileSync(join(work, ".gitignore"), "node_modules/\nx\n");
    const r = deploy(work);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /未コミットの変更があります/);
    assertNotCalled(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("deploy stops when HEAD is ahead of origin/main", { skip: !hasGit }, () => {
  const { base, work } = setup();
  try {
    sh(work, "commit", "--quiet", "--allow-empty", "-m", "local only");
    const r = deploy(work, "--dry-run");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /HEAD \([0-9a-f]{7}\) が origin\/main \([0-9a-f]{7}\) と違います/);
    assertNotCalled(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("deploy stops when origin/main moved past HEAD", { skip: !hasGit }, () => {
  const { base, work } = setup();
  try {
    sh(work, "commit", "--quiet", "--allow-empty", "-m", "pushed elsewhere");
    sh(work, "push", "--quiet", "origin", "main");
    sh(work, "reset", "--quiet", "--hard", "HEAD~1");
    const r = deploy(work, "--dry-run");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /と違います/);
    assertNotCalled(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("deploy refuses unknown options before doing anything", { skip: !hasGit }, () => {
  const { base, work } = setup();
  try {
    const r = deploy(work, "--force");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /知らないオプションです: --force/);
    assertNotCalled(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the deploy scripts never spawn through a shell", () => {
  for (const f of ["scripts/deploy.mjs", "scripts/lib/ops.mjs"]) {
    const source = readFileSync(new URL(f, repoRoot), "utf8");
    assert.doesNotMatch(source, /shell:\s*(true|process|command)/);
    assert.match(source, /shell:\s*false/);
  }
});
