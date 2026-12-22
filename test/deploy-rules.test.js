import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  deployArgs, describeDeployment, findWranglerConfig, gitStateProblems, isAccessLoginRedirect,
  isDeploymentId, isUntraceable, missingDeployPaths, npmDryRun, parseArgs, parseLsTree, rollbackProblems, settingsChecks,
} from "../scripts/lib/deploy-rules.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const ID = "0a1b2c3d-1111-4222-8333-444455556666";

test("a clean tree at origin/main may be deployed", () => {
  assert.deepEqual(gitStateProblems({ status: "", head: A, remoteHead: A }), []);
  assert.deepEqual(gitStateProblems({ status: "\n", head: A, remoteHead: A }), []);
});

test("uncommitted or untracked changes stop the deploy", () => {
  const [problem] = gitStateProblems({ status: " M public/index.html\n?? notes.txt", head: A, remoteHead: A });
  assert.match(problem, /未コミットの変更があります（2 件）/);
  assert.equal(gitStateProblems({ status: " M x\r\n", head: A, remoteHead: A }).length, 1);
});

test("HEAD that is not origin/main stops the deploy", () => {
  const problems = gitStateProblems({ status: "", head: A, remoteHead: B });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /HEAD \(aaaaaaa\) が origin\/main \(bbbbbbb\) と違います/);
});

test("an unreadable HEAD or origin/main stops the deploy", () => {
  assert.equal(gitStateProblems({ status: "", head: "", remoteHead: A }).length, 1);
  assert.match(gitStateProblems({ status: "", head: A, remoteHead: undefined })[0], /origin\/main のコミットを読めませんでした/);
});

test("dirty tree and wrong HEAD are both reported", () => {
  assert.equal(gitStateProblems({ status: "?? x", head: A, remoteHead: B }).length, 2);
});

test("ls-tree output becomes regular files only", () => {
  const out = `100644 blob ${A}\tpublic/index.html\x00100755 blob ${B}\tfunctions/api/books.js\x00`;
  assert.deepEqual(parseLsTree(out), [
    { path: "public/index.html", object: A },
    { path: "functions/api/books.js", object: B },
  ]);
  assert.deepEqual(parseLsTree(""), []);
  assert.deepEqual(parseLsTree(`100644 blob ${A}\tpublic/a file\twith tab.txt\x00`), [{ path: "public/a file\twith tab.txt", object: A }]);
});

test("symlinks, submodules and odd paths are refused", () => {
  assert.throws(() => parseLsTree(`120000 blob ${A}\tpublic/link\x00`), /通常のファイルではない/);
  assert.throws(() => parseLsTree(`160000 commit ${A}\tpublic/sub\x00`), /通常のファイルではない/);
  assert.throws(() => parseLsTree(`100644 blob ${A}\tpublic/../x\x00`), /書き出せないパス/);
  assert.throws(() => parseLsTree(`100644 blob ${A}\tpublic/..\\..\\x\x00`), /書き出せないパス/);
  assert.throws(() => parseLsTree(`100644 blob ${A}\tpublic/C:x\x00`), /書き出せないパス/);
});

test("every deploy path must be in the commit", () => {
  const files = [{ path: "public/index.html" }, { path: "functions/api/books.js" }, { path: "package.json" }];
  assert.deepEqual(missingDeployPaths(files), []);
  assert.deepEqual(missingDeployPaths(files.slice(0, 2)), ["package.json"]);
  assert.deepEqual(missingDeployPaths([{ path: "publicity/x" }, { path: "package.json" }]), ["public", "functions"]);
});

test("finds a wrangler config in the folder or any parent", () => {
  const root = resolve("/work");
  const dir = join(root, "tmp", "deploy");
  assert.equal(findWranglerConfig(dir, () => false), null);
  const parentToml = join(root, "wrangler.toml");
  assert.equal(findWranglerConfig(dir, (p) => p === parentToml), parentToml);
  const ownJson = join(dir, "wrangler.jsonc");
  assert.equal(findWranglerConfig(dir, (p) => p === ownJson || p === parentToml), ownJson);
  const redirect = join(root, ".wrangler", "deploy", "config.json");
  assert.equal(findWranglerConfig(dir, (p) => p === redirect), redirect);
});

test("deploy arguments pin project, branch and commit", () => {
  const args = deployArgs({ wranglerJs: "/w/wrangler.js", sha: A, message: "Merge pull request #9\n\nbody" });
  assert.deepEqual(args, [
    "/w/wrangler.js", "pages", "deploy", "public",
    "--project-name", "hondana", "--branch", "main",
    "--commit-hash", A, "--commit-message=Merge pull request #9", "--commit-dirty=false",
  ]);
  assert.throws(() => deployArgs({ wranglerJs: "w", sha: "abc1234", message: "x" }), /SHA/);
});

test("deployment ids must be full UUIDs", () => {
  assert.equal(isDeploymentId(ID), true);
  assert.equal(isDeploymentId("0a1b2c3d"), false);
  assert.equal(isDeploymentId(`${ID} `), false);
  assert.equal(isDeploymentId(undefined), false);
});

test("only a redirect to the Access login counts as protected", () => {
  const login = "https://team.cloudflareaccess.com/cdn-cgi/access/login/example.pages.dev?kid=1";
  assert.equal(isAccessLoginRedirect(302, login), true);
  assert.equal(isAccessLoginRedirect(200, login), false);
  assert.equal(isAccessLoginRedirect(302, null), false);
  assert.equal(isAccessLoginRedirect(302, "https://example.pages.dev/"), false);
  assert.equal(isAccessLoginRedirect(302, "https://cloudflareaccess.com.evil.example/cdn-cgi/access/login/x"), false);
  assert.equal(isAccessLoginRedirect(302, "http://team.cloudflareaccess.com/cdn-cgi/access/login/x"), false);
  assert.equal(isAccessLoginRedirect(302, "/relative"), false);
});

const deployment = (over = {}) => ({
  id: ID,
  environment: "production",
  created_on: "2026-01-01T00:00:00Z",
  latest_stage: { name: "deploy", status: "success" },
  deployment_trigger: { metadata: { commit_hash: A, commit_dirty: false } },
  ...over,
});

test("rollback needs a successful production deployment that is not live", () => {
  const current = deployment({ id: "ffffffff-1111-4222-8333-444455556666" });
  assert.deepEqual(rollbackProblems(deployment(), current), []);
  assert.deepEqual(rollbackProblems(null, current), ["そのデプロイが見つかりません。"]);
  assert.match(rollbackProblems(deployment({ environment: "preview" }), current)[0], /production のデプロイではありません/);
  assert.match(rollbackProblems(deployment({ latest_stage: { name: "deploy", status: "failure" } }), current)[0], /成功したデプロイではありません/);
  assert.match(rollbackProblems(deployment({ latest_stage: { name: "build", status: "success" } }), current)[0], /成功したデプロイではありません/);
  assert.match(rollbackProblems(deployment(), deployment())[0], /すでに本番/);
});

test("deployments are described without secrets", () => {
  assert.equal(describeDeployment(deployment()), `${ID} production aaaaaaa deploy success 2026-01-01T00:00:00Z`);
  assert.match(describeDeployment(deployment({ deployment_trigger: { metadata: { commit_dirty: true } } })), /コミット不明（未コミットの変更を含む）/);
  assert.equal(describeDeployment(null), "（なし）");
});

test("only listed options and the expected number of arguments pass", () => {
  const { flags, positional } = parseArgs([ID, "--yes"], { allowed: ["yes"], maxPositional: 1 });
  assert.deepEqual([...flags], ["yes"]);
  assert.deepEqual(positional, [ID]);
  for (const arg of ["dry-run", "-dry-run", "-n", "--force", "--dry-run=true", "--", ""]) {
    assert.throws(() => parseArgs([arg], { allowed: ["dry-run"] }), /知らないオプション|余分な引数/, arg);
  }
});

test("a dry-run option kept by npm is noticed", () => {
  assert.equal(npmDryRun({ npm_config_dry_run: "true" }), true);
  assert.equal(npmDryRun({ npm_config_dryrun: "true" }), true);
  assert.equal(npmDryRun({ npm_config_dry_run: "" }), false);
  assert.equal(npmDryRun({ npm_config_dry_run: "false", npm_config_yes: "true" }), false);
});

test("a live version without a clean commit is untraceable", () => {
  assert.equal(isUntraceable(deployment()), false);
  assert.equal(isUntraceable(null), true);
  assert.equal(isUntraceable(deployment({ deployment_trigger: { metadata: {} } })), true);
  assert.equal(isUntraceable(deployment({ deployment_trigger: { metadata: { commit_hash: A, commit_dirty: true } } })), true);
});

test("settings need a real KV id and both Access variables", () => {
  const kv = (id) => ({ BOOKSHELF: { namespace_id: id } });
  const env_vars = { CF_ACCESS_TEAM_DOMAIN: { type: "plain_text", value: "x" }, CF_ACCESS_AUD: { type: "secret_text", value: "" } };
  const results = (s) => settingsChecks(s, "x").map(([ok]) => ok);
  assert.deepEqual(results({ kv_namespaces: kv("0".repeat(32)), env_vars }), [true, true, true]);
  assert.deepEqual(results({ kv_namespaces: kv("REPLACE_WITH_KV_NAMESPACE_ID"), env_vars: {} }), [false, false, false]);
  assert.deepEqual(results({ env_vars: { ...env_vars, CF_ACCESS_TEAM_DOMAIN: { type: "plain_text", value: "" } } }), [false, false, true]);
  assert.deepEqual(results(undefined), [false, false, false]);
});
