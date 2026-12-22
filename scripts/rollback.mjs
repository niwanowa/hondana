// Roll production back to an earlier deployment.
//
//   npm run rollback                       list recent production deployments (read-only)
//   npm run rollback -- <deployment-id>        show what would change (read-only)
//   npm run rollback -- <deployment-id> --yes  roll back (changes production)
//
// The deployment id is never guessed: without one, nothing changes.
// Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
import { deploymentCommit, describeDeployment, isDeployed, isDeploymentId, npmDryRun, parseArgs, rollbackProblems } from "./lib/deploy-rules.mjs";
import { credentials, getDeployment, getProject, listProductionDeployments, reportStop, rollbackTo } from "./lib/ops.mjs";

// Same idea as waitForLive in deploy.mjs. The live id must differ from the one
// before the rollback: both may carry the same commit. Whether the API then
// shows the target's id or a new one is unconfirmed, so either is accepted as
// long as it is the target or has the target's commit.
async function waitForRollback(creds, target, previousId) {
  for (let attempt = 1; ; attempt++) {
    const live = (await getProject(creds)).canonical_deployment;
    const commit = deploymentCommit(target);
    const matches = live?.id === target.id || (commit !== null && deploymentCommit(live) === commit);
    const confirmed = matches && isDeployed(live) && live.id !== previousId;
    if (confirmed || attempt === 4) return { live, confirmed };
    await new Promise((done) => setTimeout(done, 1500));
  }
}

try {
  const { flags, positional } = parseArgs(process.argv.slice(2), { allowed: ["yes"], maxPositional: 1 });
  if (flags.has("yes") && npmDryRun(process.env)) throw new Error("--dry-run と --yes が両方付いています。本番は変えていません。");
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
      const { live, confirmed } = await waitForRollback(creds, target, current?.id);
      console.log(`今の本番: ${describeDeployment(live)}`);
      if (!confirmed) {
        throw new Error("依頼は受け付けられましたが、本番が戻し先になったことを確かめられません。ダッシュボードで確かめてください。");
      }
      console.log("次に: npm run check:prod（戻し先のコミットが origin/main の先端と違うときは、コミットの確認が NG になります）");
    }
  }
} catch (error) {
  reportStop(error);
}
