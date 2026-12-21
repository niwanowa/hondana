// Read-only checks after a production deploy.
//
//   npm run check:prod
//
// 1. The live production deployment succeeded and its commit is the tip of
//    origin/main, without uncommitted changes.
// 2. The KV binding and the CF_ACCESS_* variables are present in the project's
//    production settings and in the live deployment. Values are not printed.
// 3. Without credentials, / and /api/books on the production host and on the
//    deployment's own URL are sent to the Cloudflare Access login.
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { REMOTE_REF, deploymentCommit, describeDeployment, isAccessLoginRedirect, isDeployed, parseArgs, settingsChecks } from "./lib/deploy-rules.mjs";
import { credentials, fetchMain, getProject, reportStop } from "./lib/ops.mjs";

const PATHS = ["/", "/api/books"];

async function probe(origin, path) {
  const response = await fetch(new URL(path, origin), { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  await response.body?.cancel();
  return { status: response.status, location: response.headers.get("location") };
}

try {
  parseArgs(process.argv.slice(2));
  const creds = credentials();
  if (!creds) throw new Error("環境変数 CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を渡してください。");
  let failed = 0;
  const check = (ok, label) => {
    console.log(`${ok ? "OK  " : "NG  "} ${label}`);
    if (!ok) failed++;
  };

  const expected = fetchMain();
  const project = await getProject(creds);
  const live = project.canonical_deployment;
  console.log(`本番: ${describeDeployment(live)}`);
  check(isDeployed(live), "本番のデプロイが成功している");
  check(deploymentCommit(live) === expected, `本番のコミットが ${REMOTE_REF} (${expected.slice(0, 7)}) と同じ`);
  check(live?.deployment_trigger?.metadata?.commit_dirty === false, "未コミットの変更を含まずに上げている");
  for (const [ok, label] of [
    ...settingsChecks(project.deployment_configs?.production, "本番の設定"),
    ...settingsChecks(live, "今の本番デプロイ"),
  ]) check(ok, label);

  const origins = [
    ["本番のホスト名", project.subdomain ? `https://${project.subdomain}` : null],
    ["デプロイ固有の URL", live?.url],
  ];
  for (const [name, origin] of origins) {
    if (!origin) {
      check(false, `${name}を API から読める`);
      continue;
    }
    for (const path of PATHS) {
      const { status, location } = await probe(origin, path);
      // Only the status is printed; the login URL names the Access team.
      check(isAccessLoginRedirect(status, location), `未認証の ${new URL(path, origin).href} が Access のログインへ回される（HTTP ${status}）`);
    }
  }

  if (failed) throw new Error(`${failed} 件の確認が通りませんでした。`);
  console.log("すべて通りました。");
} catch (error) {
  reportStop(error);
}
