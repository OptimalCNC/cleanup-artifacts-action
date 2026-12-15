import { setTimeout as delay } from 'node:timers/promises';

const transient = new Set([408, 500, 502, 503, 504]);

// 每次只重发失败的请求。超时也覆盖响应体的读取。
async function request(url, method, token, allowMissing) {
  for (let attempt = 1; ; ++attempt) {
    let status;
    try {
      const response = await fetch(url, {
        method,
        headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(30_000),
        redirect: 'error',
      });
      status = response.status;
      if (status === 404 && allowMissing) return null;
      if (response.ok) return method === 'DELETE' ? true : await response.json();
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
      status = undefined;
    }

    if (attempt === 3 || (status && !transient.has(status))) {
      throw new Error(method + ' ' + url.pathname + ' 请求失败，' + (status ? 'HTTP ' + status : '网络错误或超时'));
    }
    console.warn('请求暂时失败，' + attempt + ' 秒后重试。');
    await delay(attempt * 1000);
  }
}

export function repositoryApi({ GITHUB_API_URL, GITHUB_REPOSITORY, INPUT_TOKEN }) {
  if (!INPUT_TOKEN || !GITHUB_API_URL || !/^[\w.-]+\/[\w.-]+$/.test(GITHUB_REPOSITORY)) {
    throw new Error('缺少仓库、API 地址或令牌。');
  }
  const root = GITHUB_API_URL + '/repos/' + GITHUB_REPOSITORY;
  const send = (path, method = 'GET', allowMissing = false) =>
    request(new URL(root + path), method, INPUT_TOKEN, allowMissing);

  return {
    async *pages() {
      for (let page = 1; ; page++) {
        const { artifacts } = await send('/actions/artifacts?per_page=100&page=' + page);
        if (!Array.isArray(artifacts)) throw new Error('无法读取产物列表。');
        yield artifacts;
        if (artifacts.length < 100) return;
      }
    },
    async isClosed(number) {
      const pull = await send('/pulls/' + number);
      return pull.number === number && pull.state === 'closed';
    },
    getRun: id => send('/actions/runs/' + id, 'GET', true),
    remove: id => send('/actions/artifacts/' + id, 'DELETE', true),
  };
}
