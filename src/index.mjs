import { appendFile, readFile } from 'node:fs/promises';
import { cleanup } from './cleanup.mjs';
import { repositoryApi } from './github.mjs';
import { policy } from './policy.mjs';

async function main(env) {
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  const rule = policy(env, event);
  const result = await cleanup(repositoryApi(env), rule);
  const output = Object.entries(result).map(([key, value]) => key + '=' + value).join('\n');
  const mode = rule.kind === 'skip' ? '跳过非目标构建' : rule.dryRun ? '预览' : '执行';
  const summary = mode + '，选中 ' + result.matched + ' 份产物，已删除 ' + result.deleted +
    ' 份，删除时已不存在 ' + result.missing + ' 份。';
  console.log(summary);
  await appendFile(env.GITHUB_OUTPUT, output + '\n');
  await appendFile(env.GITHUB_STEP_SUMMARY, summary + '\n');
}

main(process.env).catch(error => {
  console.error('产物清理失败。' + error.message);
  process.exitCode = 1;
});
