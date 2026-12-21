// Production deploy for the Cloudflare Pages project.
//
//   npm run deploy            deploy the tip of origin/main
//   npm run deploy:dry-run    every check and the export, but no upload
//
// Stops when: the working tree has changes (untracked files included), HEAD is
// not origin/main, tests fail, credentials are missing (real deploy only), or
// the live production commit is not part of origin/main.
//
// Only public/, functions/ and package.json of the commit are written to a
// temporary folder outside the repository, and wrangler runs there without a
// wrangler.toml, so the KV binding and variables set in the dashboard stay.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  DEPLOY_PATHS, PROJECT_NAME, PRODUCTION_BRANCH, REMOTE_REF,
  deployArgs, deploymentCommit, describeDeployment, findWranglerConfig,
  gitStateProblems, missingDeployPaths, parseFlags, parseLsTree,
} from "./lib/deploy-rules.mjs";
import { ROOT, credentials, getProject, git, localWrangler, reportStop } from "./lib/ops.mjs";

const { flags } = parseFlags(process.argv.slice(2));
const dryRun = flags.has("dry-run");
const unknown = [...flags].filter((f) => f !== "dry-run");
let workDir = null;

try {
  if (unknown.length) throw new Error(`知らないオプションです: ${unknown.map((f) => `--${f}`).join(" ")}`);
  console.log(dryRun ? "== dry-run（本番には上げません） ==" : "== 本番デプロイ ==");

  const wranglerJs = localWrangler();
  if (!wranglerJs) throw new Error("wrangler が見つかりません。先に npm ci を実行してください。");

  // 1. Git state.
  git(["fetch", "--quiet", "origin", PRODUCTION_BRANCH]);
  const status = git(["status", "--porcelain", "--untracked-files=all"]);
  const head = git(["rev-parse", "HEAD"]);
  const remoteHead = git(["rev-parse", "--verify", `${REMOTE_REF}^{commit}`]);
  const problems = gitStateProblems({ status, head, remoteHead });
  if (problems.length) throw new Error(problems.join("\n  "));
  const sha = remoteHead;
  const subject = git(["log", "-1", "--format=%s", sha]);
  console.log(`対象: ${sha} ${subject}`);

  // 2. Tests, on this exact tree.
  console.log("テストを実行します（npm test と同じ node --test）...");
  const tests = spawnSync(process.execPath, ["--test"], { cwd: ROOT, stdio: "inherit", shell: false });
  if (tests.status !== 0) throw new Error("テストが通りませんでした。");

  // 3. Current production = rollback target.
  const creds = credentials();
  let previous = null;
  if (!creds) {
    if (!dryRun) throw new Error("環境変数 CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を渡してください。");
    console.log("認証情報が無いので、今の本番は読みません（dry-run なので続けます）。");
  } else {
    const project = await getProject(creds);
    previous = project.canonical_deployment ?? null;
    console.log(`今の本番（戻し先）: ${describeDeployment(previous)}`);
    const liveCommit = deploymentCommit(previous);
    if (!liveCommit) {
      console.log("注意: 今の本番のコミットが記録されていません。main に無い変更が入っていないか、ダッシュボードで確かめてください。");
    } else if (git(["merge-base", "--is-ancestor", liveCommit, sha], { allowFail: true }) === null) {
      throw new Error(`今の本番のコミット ${liveCommit.slice(0, 7)} が ${REMOTE_REF} に含まれていません。上書きすると変更が消えるおそれがあります。`);
    }
    if (liveCommit === sha) console.log("注意: このコミットはすでに本番です。もう一度上げます。");
  }

  // 4. Export the committed files only.
  workDir = mkdtempSync(join(tmpdir(), "hondana-deploy-"));
  const config = findWranglerConfig(workDir);
  if (config) throw new Error(`一時フォルダの上に wrangler の設定ファイルがあります: ${config}`);
  const files = parseLsTree(git(["ls-tree", "-r", "-z", "--full-tree", sha, "--", ...DEPLOY_PATHS]));
  const missing = missingDeployPaths(files);
  if (missing.length) throw new Error(`コミットに無いパスがあります: ${missing.join(", ")}`);
  for (const file of files) {
    const target = join(workDir, ...file.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, git(["cat-file", "blob", file.object], { raw: true }));
  }
  console.log(`書き出し: ${files.length} ファイル（${DEPLOY_PATHS.join(", ")}）。wrangler.toml は含めません。`);

  // 5. Deploy.
  const args = deployArgs({ wranglerJs, sha, message: subject });
  const shown = ["wrangler", ...args.slice(1)].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ");
  if (dryRun) {
    console.log(`実行するコマンド（一時フォルダで）: ${shown}`);
    console.log("dry-run なので上げていません。");
  } else {
    console.log(`実行: ${shown}`);
    const result = spawnSync(process.execPath, args, { cwd: workDir, stdio: "inherit", shell: false });
    if (result.status !== 0) throw new Error("wrangler pages deploy が失敗しました。本番は変わっていないはずです。ダッシュボードで確かめてください。");
    const now = (await getProject(creds)).canonical_deployment;
    console.log(`新しい本番: ${describeDeployment(now)}`);
    if (deploymentCommit(now) !== sha) console.log(`注意: 本番のコミットが ${sha.slice(0, 7)} ではありません。`);
    console.log("次に: npm run check:prod");
    if (previous?.id) console.log(`戻すとき: npm run rollback -- ${previous.id} --yes`);
  }
  console.log(`プロジェクト: ${PROJECT_NAME}、ブランチ: ${PRODUCTION_BRANCH}`);
} catch (error) {
  reportStop(error);
} finally {
  if (workDir) {
    rmSync(workDir, { recursive: true, force: true });
    console.log("一時フォルダを消しました。");
  }
}
