# Cleanup Artifacts Action

PR 关闭后清理能确认归属的构建产物。分支推送构建结束后，只保留最近若干次构建的整套产物。可以只配置其中一种触发事件。Action 使用 Node.js 24 和调用仓库的 `GITHUB_TOKEN`，无需检出代码、安装依赖或下载产物。

将以下工作流保存到默认分支。把 `Build` 换成上游工作流的名称，把 `workflow-path` 换成对应文件路径。将 `<commit-sha>` 替换为本仓库审核过的完整提交 SHA。

```yaml
name: Cleanup artifacts
on:
  pull_request_target:
    types: [closed]
  workflow_run:
    workflows: [Build]
    branches: [main]
    types: [completed]

permissions:
  actions: read
  pull-requests: read

jobs:
  cleanup:
    runs-on: ubuntu-latest
    steps:
      - uses: OptimalCNC/cleanup-artifacts-action@<commit-sha>
        with:
          workflow-path: .github/workflows/build.yml
          branch: main
          keep-runs: '3'
          pr-match: same-repo-ref
          dry-run: 'true'
```

首次运行默认只预览。检查日志中的运行编号和产物编号，确认范围后将 `actions` 权限改为 `write`，并设置 `dry-run: 'false'`。删除无法撤销。仅清理推送构建时可以省略 `pull-requests: read`。只在可信的工作流中调用，避免在有写权限的 job 中执行 PR 代码。

| 输入 | 默认值 | 用途 |
| --- | --- | --- |
| `workflow-path` | 无 | 清理推送构建时必填，限制上游工作流文件。PR 清理覆盖本仓库内可确认归属的所有 PR 构建 |
| `branch` | 仓库默认分支 | 限制推送构建的分支，与 `workflow_run.branches` 保持一致 |
| `keep-runs` | `3` | 保留的推送构建数，正整数 |
| `pr-match` | `same-repo-ref` | PR 归属判断方式，也可设为 `linked-or-ref` |
| `dry-run` | `true` | 只列出候选产物，显式设为 `false` 才删除 |
| `token` | `github.token` | 用于访问调用仓库的 GitHub API |

PR 合并和直接关闭都会触发清理。默认使用同仓库 PR 构建调用本仓库可复用工作流时留下的唯一 `refs/pull/<number>/merge` 引用。没有可复用工作流时，可选择 `linked-or-ref` 接受 GitHub 记录的本仓库 PR 关联。来自 fork 的构建必须有明确关联。关联可能在关闭后消失，证据不足或冲突时保留产物。每次删除一组产物前复查 PR 仍关闭。关闭时尚未结束的构建以及关闭后的重跑依赖原有过期时间。

推送构建按同一工作流的 `run_number` 降序保留，仅统计有未过期产物且已结束的运行，包括失败和取消。删除前复查旧构建是否开始重跑。手动触发和普通 PR 构建的完成事件会直接跳过。Action 只清理调用仓库的 Actions 产物，保留原有的到期时间。

输出 `matched`、`deleted` 和 `missing` 分别表示复查后选中的产物数、删除成功数和删除时已不存在的数量。网络错误、超时或 HTTP 408、500、502、503、504 会等待 1 秒、2 秒，最多重试当前请求两次。权限错误会使步骤失败。若中途失败，已完成的删除仍然生效。

在 Node.js 24 下运行 `node --test --test-isolation=none test/*.test.mjs` 验证清理规则和请求处理。
