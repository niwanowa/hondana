// Production deploy for the Cloudflare Pages project.
//
//   npm run deploy            deploy the tip of origin/main
//   npm run deploy:dry-run    every check and the export, but no upload
//   npm run deploy -- --allow-unknown-production
//                             go on although the live version has no clean
//                             commit on record
//
// Stops when: the working tree has changes (untracked files included), HEAD is
// not origin/main, tests fail, credentials are missing (real deploy only), the
// project's production branch is not main, or the live production commit is
// unknown or not part of origin/main. Unknown arguments stop it as well.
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
  gitStateProblems, isDeployed, isUntraceable, missingDeployPaths, npmDryRun, parseArgs, parseLsTree,
} from "./lib/deploy-rules.mjs";
import { ROOT, credentials, fetchMain, getProject, git, localWrangler, reportStop } from "./lib/ops.mjs";

const ALLOW_UNKNOWN = "allow-unknown-production";
let workDir = null;

// The project can lag a moment behind wrangler, so ask a few times. The id must
// change too: the commit alone says nothing when the same commit is redeployed.
async function waitForLive(creds, sha, previousId) {
  for (let attempt = 1; ; attempt++) {
    const live = (await getProject(creds)).canonical_deployment;
    const confirmed = deploymentCommit(live) === sha && isDeployed(live) && live.id !== previousId;
    if (confirmed || attempt === 4) return { live, confirmed };
    await new Promise((done) => setTimeout(done, 1500));
  }
}

try {
  const { flags } = parseArgs(process.argv.slice(2), { allowed: ["dry-run", ALLOW_UNKNOWN] });
  const dryRun = flags.has("dry-run") || npmDryRun(process.env);
  console.log(dryRun ? "== dry-run（本番には上げません） ==" : "== 本番デプロイ ==");

  const wranglerJs = localWrangler();
  if (!wranglerJs) throw new Error("wrangler が見つかりません。先に npm ci を実行してください。");

  // 1. Git state.
  const remoteHead = fetchMain();
  const status = git(["status", "--porcelain", "--untracked-files=all"]);
  const head = git(["rev-parse", "HEAD"]);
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
    if (project.production_branch !== PRODUCTION_BRANCH) {
      throw new Error(`Pages の本番ブランチが ${PRODUCTION_BRANCH} ではありません（${project.production_branch ?? "不明"}）。このままだと preview に上がります。`);
    }
    previous = project.canonical_deployment ?? null;
    console.log(`今の本番（戻し先）: ${describeDeployment(previous)}`);
    const liveCommit = deploymentCommit(previous);
    if (isUntraceable(previous)) {
      const reason = "今の本番のコミットが記録されていないか、未コミットの変更を含んでいます。main に無い変更が消えるおそれがあります。";
      if (!flags.has(ALLOW_UNKNOWN)) throw new Error(`${reason}\n  確かめたうえで続けるなら: npm run deploy -- --${ALLOW_UNKNOWN}`);
      console.log(`注意: ${reason}--${ALLOW_UNKNOWN} が付いているので続けます。`);
    }
    if (liveCommit && git(["merge-base", "--is-ancestor", liveCommit, sha], { allowFail: true }) === null) {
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
    if (result.status !== 0) throw new Error("wrangler pages deploy が失敗しました。本番が変わったかどうかは npm run rollback（一覧）かダッシュボードで確かめてください。");
    if (previous?.id) console.log(`戻すとき: npm run rollback -- ${previous.id} --yes`);
    const { live, confirmed } = await waitForLive(creds, sha, previous?.id);
    console.log(`今の本番: ${describeDeployment(live)}`);
    if (!confirmed) {
      throw new Error(`wrangler は成功しましたが、本番が ${sha.slice(0, 7)} になったことを確かめられません。ダッシュボードで確かめてください。`);
    }
    console.log("次に: npm run check:prod");
  }
  console.log(`プロジェクト: ${PROJECT_NAME}、ブランチ: ${PRODUCTION_BRANCH}`);
} catch (error) {
  reportStop(error);
} finally {
  if (workDir) {
    try {
      // Windows can hold files for a moment after wrangler exits.
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      console.log("一時フォルダを消しました。");
    } catch (error) {
      console.error(`注意: 一時フォルダを消せませんでした（${error.code}）: ${workDir}`);
    }
  }
}
