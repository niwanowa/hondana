// Read-only checks after a production deploy.
//
//   npm run check:prod
//
// 1. The live production deployment succeeded and its commit is the tip of
//    origin/main.
// 2. Without credentials, / and /api/books on the production host and on the
//    deployment's own URL are sent to the Cloudflare Access login.
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { REMOTE_REF, PRODUCTION_BRANCH, deploymentCommit, describeDeployment, isAccessLoginRedirect } from "./lib/deploy-rules.mjs";
import { credentials, getProject, git, reportStop } from "./lib/ops.mjs";

const PATHS = ["/", "/api/books"];

async function probe(origin, path) {
  const response = await fetch(new URL(path, origin), { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  await response.body?.cancel();
  return { status: response.status, location: response.headers.get("location") };
}

try {
  const creds = credentials();
  if (!creds) throw new Error("環境変数 CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を渡してください。");
  let failed = 0;
  const check = (ok, label) => {
    console.log(`${ok ? "OK  " : "NG  "} ${label}`);
    if (!ok) failed++;
  };

  git(["fetch", "--quiet", "origin", PRODUCTION_BRANCH]);
  const expected = git(["rev-parse", "--verify", `${REMOTE_REF}^{commit}`]);
  const project = await getProject(creds);
  const live = project.canonical_deployment;
  console.log(`本番: ${describeDeployment(live)}`);
  check(live?.latest_stage?.status === "success", "本番のデプロイが成功している");
  check(deploymentCommit(live) === expected, `本番のコミットが ${REMOTE_REF} (${expected.slice(0, 7)}) と同じ`);

  const origins = [];
  if (project.subdomain) origins.push(`https://${project.subdomain}`);
  if (live?.url) origins.push(live.url);
  if (!origins.length) throw new Error("本番のホスト名を API から読めませんでした。");
  for (const origin of origins) {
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
