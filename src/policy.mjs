export const positive = value => Number.isSafeInteger(value) && value > 0;

function choice(value, allowed, name) {
  if (!allowed.includes(value)) throw new Error(name + ' 必须为 ' + allowed.join(' 或 ') + '。');
  return value;
}

export function policy(env, payload) {
  const mode = choice(env.INPUT_MODE, ['pr', 'branch'], 'mode');
  const dryRun = choice(env['INPUT_DRY-RUN'], ['true', 'false'], 'dry-run') === 'true';
  const repo = env.GITHUB_REPOSITORY;
  const details = payload.repository;
  if (!repo || details?.full_name !== repo || !positive(details.id)) throw new Error('事件与调用仓库不匹配。');
  const common = { dryRun, repo, repoId: details.id };

  if (mode === 'pr') {
    if (env.GITHUB_EVENT_NAME !== 'pull_request_target' || payload.action !== 'closed') {
      throw new Error('pr 模式需要 pull_request_target.closed 事件。');
    }
    const number = payload.pull_request?.number;
    if (!positive(number)) throw new Error('缺少有效的 PR 编号。');
    const match = choice(env['INPUT_PR-MATCH'], ['same-repo-ref', 'linked-or-ref'], 'pr-match');
    return { ...common, kind: 'pr', number, match };
  }

  if (env.GITHUB_EVENT_NAME !== 'workflow_run' || payload.action !== 'completed') {
    throw new Error('branch 模式需要 workflow_run.completed 事件。');
  }
  const source = payload.workflow_run;
  if (!source?.event) throw new Error('缺少上游工作流事件。');
  const branch = env.INPUT_BRANCH || details.default_branch;
  if (!branch) throw new Error('无法确定目标分支。');
  if (source.event !== 'push' || source.head_branch !== branch) return { ...common, kind: 'skip' };

  const path = env['INPUT_WORKFLOW-PATH'];
  const count = env['INPUT_KEEP-RUNS'];
  if (path && !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) {
    throw new Error('workflow-path 必须是 .github/workflows/ 下的工作流文件。');
  }
  if (!/^[1-9]\d*$/.test(count) || !positive(Number(count))) throw new Error('keep-runs 必须是正整数。');
  const selection = { ...common, kind: 'push', path, branch, workflowId: source.workflow_id, keep: Number(count) };
  if (!positive(selection.workflowId) || !matchesPush(selection, source)) {
    throw new Error('上游运行与指定的仓库或工作流不匹配。');
  }
  return selection;
}

export function matchesPush(rule, run) {
  return run?.status === 'completed' && run.event === 'push' &&
    run.head_branch === rule.branch && run.head_repository?.full_name === rule.repo &&
    run.workflow_id === rule.workflowId && (!rule.path || run.path === rule.path) && positive(run.run_number);
}

// 关闭后 GitHub 的 PR 关联可能已清空。同仓库的可复用工作流仍可能携带合并引用。
export function pullNumber(rule, run) {
  const local = run.head_repository?.full_name === rule.repo;
  const linked = rule.match === 'linked-or-ref';
  if (run.event !== 'pull_request' || (!local && !linked)) return;
  const evidence = new Set();
  if (linked) {
    for (const association of run.pull_requests ?? []) {
      if (association.base?.repo?.id !== rule.repoId || !positive(association.number)) return;
      evidence.add(association.number);
    }
    if (!local && evidence.size !== 1) return;
  }

  const prefix = rule.repo.toLowerCase() + '/.github/workflows/';
  for (const item of run.referenced_workflows ?? []) {
    if (!item.path?.toLowerCase().startsWith(prefix)) continue;
    const ref = item.ref?.match(/^refs\/pull\/([1-9]\d*)\/merge$/);
    if (ref && positive(Number(ref[1]))) evidence.add(Number(ref[1]));
  }
  if (evidence.size === 1) return evidence.values().next().value;
}
