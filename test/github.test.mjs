import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repositoryApi } from '../src/github.mjs';

function client(t, handler) {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.example.org');
    assert.equal(init.headers.authorization, 'Bearer for-tests-only');
    assert.equal(init.redirect, 'error');
    return handler(url, init.method);
  });
  return repositoryApi({
    INPUT_TOKEN: 'for-tests-only',
    GITHUB_API_URL: 'https://api.example.org',
    GITHUB_REPOSITORY: 'example/beacon',
  });
}

test('分页请求在不足一页时结束', async t => {
  let page = 0;
  const api = client(t, (url, method) => {
    assert.equal(method, 'GET');
    assert.equal(url.pathname, '/repos/example/beacon/actions/artifacts');
    assert.equal(url.searchParams.get('page'), String(++page));
    assert.equal(url.searchParams.get('per_page'), '100');
    return Response.json({ artifacts: Array(page === 1 ? 100 : 2).fill({}) });
  });
  const sizes = [];
  for await (const items of api.pages()) sizes.push(items.length);
  assert.deepEqual(sizes, [100, 2]);
});

test('连接中断和 503 仅重试本次请求，第三次可以成功', async t => {
  let calls = 0;
  const api = client(t, (url, method) => {
    assert.equal(url.pathname, '/repos/example/beacon/pulls/47');
    assert.equal(method, 'GET');
    if (++calls === 1) throw new TypeError('connection closed');
    if (calls === 2) return new Response(null, { status: 503 });
    return Response.json({ number: 47, state: 'closed' });
  });
  assert.equal(await api.isClosed(47), true);
  assert.equal(calls, 3);
});

test('临时错误最多重试两次', async t => {
  let calls = 0;
  const api = client(t, () => {
    ++calls;
    return new Response(null, { status: 408 });
  });
  await assert.rejects(api.getRun(2), /408/);
  assert.equal(calls, 3);
});

test('权限错误立即返回，只有读取运行和删除产物时容忍 404', async t => {
  const methods = [];
  const api = client(t, (url, method) => {
    methods.push(method);
    return new Response(null, { status: url.pathname.endsWith('/31') ? 403 : 404 });
  });
  await assert.rejects(api.remove(31), /403/);
  assert.equal(await api.remove(32), null);
  assert.equal(await api.getRun(45), null);
  await assert.rejects(api.isClosed(22), /404/);
  assert.deepEqual(methods, ['DELETE', 'DELETE', 'GET', 'GET']);
});

test('首次删除响应丢失，重试时已不存在', async t => {
  const calls = [];
  const api = client(t, (url, method) => {
    assert.equal(method, 'DELETE');
    calls.push(url.pathname);
    return new Response(null, { status: calls.length === 1 ? 502 : 404 });
  });
  assert.equal(await api.remove(112), null);
  assert.deepEqual(calls, Array(2).fill('/repos/example/beacon/actions/artifacts/112'));
});
