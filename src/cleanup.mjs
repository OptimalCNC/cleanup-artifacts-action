import { matchesPush, positive, pullNumber } from './policy.mjs';

// 先固定所有页的 ID，再开始删除，避免删除导致分页移动。
async function snapshot(api, rule) {
  const groups = new Map();
  for await (const page of api.pages()) {
    for (const artifact of page) {
      if (artifact.expired) continue;
      const origin = artifact.workflow_run;
      if (!positive(origin?.id) || !positive(artifact.id)) {
        console.warn('保留无法识别运行或产物编号的记录。');
        continue;
      }
      if (rule.kind === 'push' && origin.head_branch && origin.head_branch !== rule.branch) continue;
      if (!groups.has(origin.id)) groups.set(origin.id, new Set());
      groups.get(origin.id).add(artifact.id);
    }
  }
  return groups;
}

async function* candidates(api, rule) {
  if (rule.kind === 'skip') return;
  if (rule.kind === 'pr' && !await api.isClosed(rule.number)) return;

  const history = [];
  for (const [id, artifacts] of await snapshot(api, rule)) {
    const run = await api.getRun(id);
    if (run?.id !== id || run.repository?.id !== rule.repoId || run.repository?.full_name !== rule.repo) continue;
    if (rule.kind === 'push') {
      if (matchesPush(rule, run)) history.push({ number: run.run_number, id, artifacts });
      continue;
    }
    if (run.event !== 'pull_request') continue;
    const number = pullNumber(rule, run);
    if (!number) {
      console.warn('无法唯一识别 PR，保留运行 ' + id + ' 的产物。');
      continue;
    }
    if (number !== rule.number || run.status !== 'completed') continue;
    if (!await api.isClosed(number)) return;
    yield { id, artifacts };
  }

  if (rule.kind !== 'push') return;
  // 构建号在重跑时保持不变。失败或取消的运行也可能包含诊断产物。
  history.sort((a, b) => b.number - a.number);
  for (const entry of history.slice(rule.keep)) {
    const latest = await api.getRun(entry.id);
    if (latest?.id === entry.id && latest.run_number === entry.number &&
        latest.repository?.id === rule.repoId && matchesPush(rule, latest)) yield entry;
  }
}

export async function cleanup(api, rule) {
  const totals = { matched: 0, deleted: 0, missing: 0 };
  for await (const { id, artifacts } of candidates(api, rule)) {
    console.log('运行 ' + id + ' 选中产物 ' + [...artifacts].join(', '));
    totals.matched += artifacts.size;
    if (rule.dryRun) continue;
    for (const artifact of artifacts) {
      if (await api.remove(artifact)) totals.deleted++;
      else totals.missing++;
    }
  }
  return totals;
}
