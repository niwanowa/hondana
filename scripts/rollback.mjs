// Roll production back to an earlier deployment.
//
//   npm run rollback                       list recent production deployments (read-only)
//   npm run rollback -- <deployment-id>        show what would change (read-only)
//   npm run rollback -- <deployment-id> --yes  roll back (changes production)
//
// The deployment id is never guessed: without one, nothing changes.
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { describeDeployment, isDeploymentId, parseFlags, rollbackProblems } from "./lib/deploy-rules.mjs";
import { credentials, getDeployment, getProject, listProductionDeployments, reportStop, rollbackTo } from "./lib/ops.mjs";

const { flags, positional } = parseFlags(process.argv.slice(2));

try {
  const unknown = [...flags].filter((f) => f !== "yes");
  if (unknown.length) throw new Error(`知らないオプションです: ${unknown.map((f) => `--${f}`).join(" ")}`);
  if (positional.length > 1) throw new Error("デプロイ ID は 1 つだけ指定してください。");
  const creds = credentials();
  if (!creds) throw new Error("環境変数 CLOUDFLARE_API_TOKEN と CLOUDFLARE_ACCOUNT_ID を渡してください。");

  const current = (await getProject(creds)).canonical_deployment;
  console.log(`今の本番: ${describeDeployment(current)}`);

  const [id] = positional;
  if (!id) {
    console.log("最近の production デプロイ:");
    for (const d of await listProductionDeployments(creds, 10)) console.log(`  ${describeDeployment(d)}`);
    console.log("戻すときは: npm run rollback -- <デプロイ ID> --yes");
    if (flags.has("yes")) throw new Error("デプロイ ID が指定されていないので、何も変えていません。");
  } else {
    if (!isDeploymentId(id)) throw new Error("デプロイ ID は完全な UUID で指定してください（短縮形は使えません）。");
    const target = await getDeployment(creds, id);
    console.log(`戻し先: ${describeDeployment(target)}`);
    const problems = rollbackProblems(target, current);
    if (problems.length) throw new Error(problems.join("\n  "));
    if (!flags.has("yes")) {
      console.log("確認だけです。本番は変えていません。戻すときは --yes を付けてもう一度実行してください。");
    } else {
      const result = await rollbackTo(creds, id);
      console.log(`ロールバックを依頼しました: ${describeDeployment(result)}`);
      const now = (await getProject(creds)).canonical_deployment;
      console.log(`今の本番: ${describeDeployment(now)}`);
      console.log("次に: npm run check:prod（本番のコミットが origin/main と違うので、コミットの確認は NG になります）");
    }
  }
} catch (error) {
  reportStop(error);
}
