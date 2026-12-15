import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup } from '../src/cleanup.mjs';
import { policy } from '../src/policy.mjs';

const repository = { id: 31, full_name: 'sample/lantern', default_branch: 'trunk' };
const pipeline = '.github/workflows/build.yaml';
const env = {
  GITHUB_REPOSITORY: repository.full_name,
  'INPUT_DRY-RUN': 'false',
  'INPUT_KEEP-RUNS': '3',
  'INPUT_PR-MATCH': 'same-repo-ref',
};

function build(id, changes = {}) {
  return {
    id, run_number: id, workflow_id: 8, repository, head_repository: repository,
    status: 'completed', event: 'push', path: pipeline, head_branch: 'trunk', ...changes,
  };
}

function pushRule(inputs = {}, changes = {}) {
  return policy({ ...env, GITHUB_EVENT_NAME: 'workflow_run', INPUT_MODE: 'branch', ...inputs }, {
    repository, action: 'completed', workflow_run: build(90, changes),
  });
}

function closedRule(inputs = {}) {
  return policy({ ...env, GITHUB_EVENT_NAME: 'pull_request_target', INPUT_MODE: 'pr', ...inputs },
    { repository, action: 'closed', pull_request: { number: 18 } });
}

function artifact(id, run, extra = {}) {
  return { id, workflow_run: { id: run }, expired: false, ...extra };
}

function fake(runs, extra = []) {
  const deleted = [];
  const records = new Map(runs.map(run => [run.id, run]));
  let scanned = false;
  const api = {
    async *pages() {
      yield runs.map(run => artifact(run.id * 10, run.id));
      yield extra;
      scanned = true;
    },
    async getRun(id) { return records.get(id); },
    async isClosed(number) { assert.equal(number, 18); return true; },
    async remove(id) {
      assert.ok(scanned, '删除必须等到分页结束');
      deleted.push(id);
      return true;
    },
  };
  return { api, deleted };
}

test('按构建号保留三套，失败和取消也计数，重跑不改变顺序', async () => {
  const { api, deleted } = fake([
    build(70, { run_number: 1, run_attempt: 4 }), build(5, { conclusion: 'cancelled' }),
    build(3), build(4, { conclusion: 'failure' }), build(2), build(6, { status: 'queued' }),
  ], [artifact(701, 70), artifact(702, 70, { expired: true }), artifact(21, 2), artifact(31, 3)]);
  const result = await cleanup(api, pushRule());
  assert.deepEqual(deleted, [20, 21, 700, 701]);
  assert.deepEqual(result, { matched: 4, deleted: 4, missing: 0 });
});

test('不同仓库、分支、工作流和事件不占用名额，过期和重复项跳过', async () => {
  const { api, deleted } = fake([
    build(1), build(2), build(3, { event: 'workflow_dispatch' }), build(4, { event: 'pull_request' }),
    build(5, { head_branch: 'other' }), build(6, { workflow_id: 9, path: '.github/workflows/lint.yml' }),
    build(7, { workflow_id: 16 }), build(8, { head_repository: null }),
    build(9, { repository: { ...repository, id: 99 } }), build(11, { run_number: 0 }),
  ], [artifact(10, 1), artifact(12, 1, { expired: true }), { id: 88 }]);
  await cleanup(api, pushRule({ 'INPUT_KEEP-RUNS': '1' }));
  assert.deepEqual(deleted, [10]);
});

test('预览与执行选择同一批 ID，预览不能调用删除', async () => {
  const { api, deleted } = fake([build(1), build(2), build(3), build(4)]);
  const preview = await cleanup(api, pushRule({ 'INPUT_DRY-RUN': 'true' }));
  assert.deepEqual(deleted, []);
  assert.deepEqual(preview, { matched: 1, deleted: 0, missing: 0 });
  assert.equal((await cleanup(api, pushRule())).deleted, preview.matched);
  assert.deepEqual(deleted, [10]);
});

test('删除前已消失或开始重跑的旧构建不会被清理', async () => {
  const { api, deleted } = fake([build(1), build(2), build(3), build(4), build(5)]);
  const seen = new Set();
  api.getRun = async id => {
    if (seen.has(id)) return id === 1 ? null : build(id, { status: 'in_progress' });
    seen.add(id);
    return build(id);
  };
  await cleanup(api, pushRule());
  assert.deepEqual(deleted, []);
});

test('非推送事件和其他分支无须访问 API，可配置目标分支', async () => {
  for (const event of ['workflow_dispatch', 'pull_request', 'schedule']) {
    assert.equal((await cleanup({}, pushRule({}, { event }))).matched, 0);
  }
  assert.equal((await cleanup({}, pushRule({ INPUT_BRANCH: 'next' }))).matched, 0);
  assert.equal(pushRule({ INPUT_BRANCH: 'next' }, { head_branch: 'next' }).kind, 'push');
});

test('清理目标必须显式指定，错误的事件不能切换目标', () => {
  for (const mode of [undefined, '', 'other']) {
    assert.throws(() => closedRule({ INPUT_MODE: mode }), /mode/);
    assert.throws(() => pushRule({ INPUT_MODE: mode }), /mode/);
  }
  assert.throws(() => pushRule({ INPUT_MODE: 'pr' }), /pull_request_target/);
  assert.throws(() => closedRule({ INPUT_MODE: 'branch' }), /workflow_run/);
  assert.throws(() => pushRule({ GITHUB_EVENT_NAME: 'push' }), /workflow_run/);
  assert.throws(() => policy({ ...env, INPUT_MODE: 'pr', GITHUB_EVENT_NAME: 'pull_request_target' },
    { repository, action: 'opened', pull_request: { number: 18 } }), /closed/);
});

test('省略路径时按上游工作流 ID 清理，重命名不拆分历史，同名文件不能越界', async () => {
  const { api, deleted } = fake([
    build(1, { path: '.github/workflows/previous.yml' }), build(2), build(3),
    build(4, { workflow_id: 12 }), build(5, { workflow_id: 12 }),
  ]);
  await cleanup(api, pushRule({ 'INPUT_KEEP-RUNS': '2', 'INPUT_WORKFLOW-PATH': '' }));
  assert.deepEqual(deleted, [10]);
  assert.throws(() => pushRule({}, { workflow_id: undefined }), /上游/);
  assert.throws(() => pushRule({ 'INPUT_WORKFLOW-PATH': pipeline }, { workflow_id: 0 }), /上游/);
});

test('显式路径进一步限制触发来源和历史运行', async () => {
  const inputs = { 'INPUT_WORKFLOW-PATH': pipeline, 'INPUT_KEEP-RUNS': '1' };
  const { api, deleted } = fake([
    build(1, { path: '.github/workflows/previous.yml' }), build(2), build(3),
  ]);
  await cleanup(api, pushRule(inputs));
  assert.deepEqual(deleted, [20]);
  assert.throws(() => pushRule(inputs, { path: pipeline + '.bak' }), /上游/);
  assert.throws(() => pushRule({ 'INPUT_WORKFLOW-PATH': 'build.yaml' }), /workflow-path/);
});

test('缺失或不匹配的输入和触发来源被拒绝', () => {
  for (const count of ['0', '-1', '3days', '', '2.5', '9007199254740992']) {
    assert.throws(() => pushRule({ 'INPUT_KEEP-RUNS': count }), /keep-runs/);
  }
  assert.throws(() => pushRule({ 'INPUT_DRY-RUN': 'no' }), /dry-run/);
  assert.throws(() => pushRule({}, { head_repository: null }), /上游/);
  assert.throws(() => closedRule({ 'INPUT_PR-MATCH': 'branch' }), /pr-match/);
});

const ref = number => ({
  path: 'sample/lantern/.github/workflows/unit.yml@abc',
  ref: 'refs/pull/' + number + '/merge',
});
const link = { number: 18, base: { repo: { id: 31 } } };
const fork = { full_name: 'other/lantern' };
const pull = (id, changes) => build(id, {
  event: 'pull_request', pull_requests: [], referenced_workflows: [ref(18)], ...changes,
});

test('同仓库 PR 引用须唯一，保留重名分支、冲突、外部引用和仍在运行的产物', async () => {
  const { api, deleted } = fake([
    pull(1), pull(2, { referenced_workflows: [ref(18), ref(18)] }),
    pull(3, { referenced_workflows: [ref(17)] }), pull(4, { status: 'in_progress' }),
    pull(5, { referenced_workflows: [ref(18), ref(17)] }), build(6),
    pull(7, { referenced_workflows: [{ ...ref(18), path: 'other/lantern/.github/workflows/test.yml' }] }),
    pull(8, { head_repository: fork, pull_requests: [link] }),
    pull(9, { referenced_workflows: [], pull_requests: [link] }),
  ], [artifact(11, 1)]);
  await cleanup(api, closedRule());
  assert.deepEqual(deleted, [10, 11, 20]);
});

test('关联模式要求 fork 有明确的本仓库关联，证据冲突时保留', async () => {
  const { api, deleted } = fake([
    pull(1, { head_repository: fork, pull_requests: [link], referenced_workflows: [] }),
    pull(2, { head_repository: fork }),
    pull(3, { pull_requests: [{ ...link, number: 3 }] }),
    pull(4, { pull_requests: [{ ...link, base: { repo: { id: 42 } } }] }),
    pull(5), pull(6, { pull_requests: [link], referenced_workflows: [] }),
  ]);
  await cleanup(api, closedRule({ 'INPUT_PR-MATCH': 'linked-or-ref' }));
  assert.deepEqual(deleted, [10, 50, 60]);
});

test('PR 重新打开后停止清理，包括第一轮删除之前', async () => {
  for (const states of [[false], [true, false], [true, true, false]]) {
    const { api, deleted } = fake([pull(1), pull(2)]);
    const expected = states.length === 3 ? [10] : [];
    api.isClosed = async () => states.shift();
    await cleanup(api, closedRule());
    assert.deepEqual(deleted, expected);
  }
});

test('产物已经消失时继续处理，权限错误终止本次清理', async () => {
  const { api } = fake([pull(1), pull(2)]);
  api.remove = async id => id === 10 ? null : true;
  assert.deepEqual(await cleanup(api, closedRule()), { matched: 2, deleted: 1, missing: 1 });
  api.remove = async () => { throw new Error('403'); };
  await assert.rejects(cleanup(api, closedRule()), /403/);
});
