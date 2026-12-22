---
title: CLI 指南
description: 在终端中定位 daemon、工作区和 Agent，输出机器可读格式，并用 Alp CLI 编写多 Agent 自动化脚本。
nav: CLI 指南
---

# CLI 指南 {#the-cli}

`alp` 是 Alp daemon 的命令行界面。你可以用它在终端中运行和监控 Agent、编写 shell 脚本，以及让编程 Agent 编排其他 Agent。

直接运行不带参数的 `alp` 会启动新手引导（`alp onboard`）。传入一个已存在的目录路径（例如 `alp .` 或 `alp ~/dev/my-app`）会在 Alp Desktop 中打开该目录。运行 `alp --help` 或 `alp <command> --help` 查看内置用法，或在 [CLI 命令参考](/docs/reference/cli)中查阅完整命令和参数。

```bash
alp ls                                        # List active agents
alp run --provider codex "fix the flaky test" # Start an agent and wait for it
alp logs <agent-id> --tail 20                 # Read curated timeline output
alp status                                    # Check local daemon status
```

## 上下文与目标 {#context-and-targets}

每条连接 daemon 的命令都会先解析目标 daemon、必要时的工作区，以及命令行中传入的资源标识符。

### 选择 daemon {#selecting-a-daemon}

在命令名前或后传入[全局选项](/docs/reference/cli#global-options) `--home <path>` 或 `--host <target>`，以指定执行命令的 daemon。两者都省略时，CLI 会检查 `ALP_HOME` 和 `ALP_HOST`，最后回退到 `~/.alp`。

| 选择器                                       | 目标 daemon                                     |
| -------------------------------------------- | ----------------------------------------------- |
| `--home <path>`                              | 本地 daemon 目录，覆盖 `ALP_HOME` 和 `ALP_HOST` |
| `--host <target>`                            | 显式端点，覆盖 `ALP_HOME` 和 `ALP_HOST`         |
| 同时传入两个参数，或重复传入冲突参数         | 失败并返回 `TARGET_AMBIGUOUS`                   |
| 仅设置 `ALP_HOME` 或仅设置 `ALP_HOST`        | 对应的本地目录或端点                            |
| 同时设置 `ALP_HOME` 和 `ALP_HOST` 且未传参数 | 失败并返回 `TARGET_AMBIGUOUS`                   |
| 均未提供                                     | 默认本地目录 `~/.alp`                           |

仅限本地运行的命令（`onboard`、`start`、`daemon run`、`daemon config` 和 `daemon set-password`）会拒绝 `--host` 并忽略 `ALP_HOST`。

`--host` 选项和 `ALP_HOST` 支持所有标准的 Alp daemon 端点格式：

| 端点格式                    | 示例                                     |
| --------------------------- | ---------------------------------------- |
| `host:port`                 | `devbox:6868` 或 `100.64.0.12:6868`      |
| `ws://` 或 `wss://`         | `wss://alp.example.com/ws`               |
| Unix socket 或 Windows 管道 | `/run/alp/daemon.sock` 或 `\\.\pipe\alp` |
| `ssh://`                    | `ssh://deploy@build-box?daemonPort=6868` |
| 中继配对邀请 URL            | `https://app.paseo.sh/#offer=...`        |

中继配对连接的初始握手最长等待 90 秒。如果目标 daemon 在[访问控制与权限](/docs/server/access-and-permissions)配置中要求身份验证，请在环境中设置 `ALP_PASSWORD`，或在 `ssh://` URI 中添加 `?password=...`。通过 `--home` 连接本地 daemon 时，CLI 使用仅限当前用户的本地 IPC socket，不需要 `ALP_PASSWORD`。

### 工作区定位 {#workspace-placement}

运行 `alp run` 时，CLI 按以下顺序选择目标工作区：

1. `--new-workspace local|worktree` 为本次运行创建一个新的本地工作区或 worktree 工作区，覆盖 `ALP_AGENT_ID` 和 `ALP_WORKSPACE_ID`（不能与 `--workspace` 同时使用）。
2. `--workspace <id>` 显式选择已有工作区。
3. 在目标 daemon 上校验过的 `ALP_AGENT_ID`：当 Alp 中的 Agent 对自身所在的 daemon 运行 `alp run` 且未传入 `--new-workspace` 或 `--workspace` 时，新 Agent 会作为它的子 Agent 在调用方的工作区中启动。同时传入 `--workspace <id>` 或 `--new-workspace` 会把子 Agent 放到指定工作区，同时保留父子关系。如果命令通过 `--host` 或 `--home` 指向另一台 daemon，`ALP_AGENT_ID` 在该 daemon 上不存在，因此会被忽略。
4. `ALP_WORKSPACE_ID`：在工作区终端和 Agent 会话中自动设置为当前工作区 ID。
5. 否则，`alp run` 为 `--cwd`（或当前目录）创建一个新的本地工作区。

当同一个目录对应多个工作区时，`alp script` 和 `alp terminal` 等工作区命令支持用 `--workspace <id>` 明确指定目标。`alp workspace setup`、`rename` 和 `archive` 则将工作区 ID 作为位置参数传入。

### 解析标识符 {#resolving-ids}

不同资源类型的标识符匹配规则如下：

- **Agent**：支持完整 UUID、无歧义的不区分大小写 ID 前缀，以及精确或部分标题。出现歧义时会直接失败而不做任何修改。
- **终端**：支持精确终端 ID、无歧义的不区分大小写 ID 前缀，以及精确或部分终端名称。
- **已连接主机（`alp host`）**：必须使用精确的 `registrationId`（例如 `hst_...`），不能使用主机标签。
- **工作区、项目、定时任务和使用量报告**：必须使用对应 `ls` 或 `create` 命令返回的精确 ID。

标题和标签可能会更改或重名，因此在脚本中应保存并传入完整 ID。

## 机器可读输出与脚本编写 {#machine-readable-output-and-scripting}

大多数命令默认打印适合人类阅读的表格。使用全局输出选项可为 shell 脚本和管道生成稳定格式的数据：

| 选项                               | 行为                           |
| ---------------------------------- | ------------------------------ |
| `-o, --format <table\|json\|yaml>` | 选择输出格式（默认为 `table`） |
| `--json`                           | `--format json` 的别名         |
| `-q, --quiet`                      | 最小化输出（仅打印资源 ID）    |
| `--no-headers`                     | 省略表格表头行                 |
| `--no-color`                       | 禁用终端 ANSI 颜色             |

要让 Agent 运行返回结构化结果，可向 `alp run` 传入 `--output-schema`，指定一个 JSON Schema 文件路径或内联 JSON Schema 对象。该模式只在 stdout 输出通过校验的 JSON 数据，不能与 `--no-wait` 同时使用。

捕获 Agent ID、等待完成并确认其达到 `idle` 后查看结果：

```bash
agent_id=$(alp run --provider codex --no-wait -q --title api-tests "run the API test suite and fix failures")
status=$(alp wait "$agent_id" --json | jq -r '.status')
if [ "$status" = "idle" ]; then
  alp logs "$agent_id" --tail 10
else
  echo "Agent stopped with status: $status" >&2
  exit 1
fi
```

以换行分隔的 JSON（NDJSON）流式读取实时时间线条目：

```bash
alp attach "$agent_id" --json | jq -r '.type'
alp logs "$agent_id" -f --json | jq -c 'select(.type == "tool_call")'
```

在流式 JSON 模式下，状态提示会写入 stderr，因此 stdout 始终保持合法的 NDJSON。

在循环中校验结构化结论：

```bash
verdict=$(alp run --provider claude \
  --output-schema '{"type":"object","properties":{"passed":{"type":"boolean"},"summary":{"type":"string"}},"required":["passed","summary"],"additionalProperties":false}' \
  "verify that all unit tests pass and summarize any remaining failures")

echo "$verdict" | jq -e '.passed == true' >/dev/null
```

## 退出码 {#exit-codes}

| 退出码            | 含义                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `0`               | 命令执行成功。即使单个使用量报告不可用或失败，`alp usage` 也会返回 `0`。                                                    |
| `1`               | 命令失败，包括参数无效、目标缺失或有歧义、无法连接 daemon，或操作被阻止（例如 `PROJECT_REMOVE_BLOCKED` 或非强制归档警告）。 |
| supervisor 退出码 | `alp daemon run` 在前台保持运行，退出时透传本地 supervisor 进程的退出码。                                                   |

错误信息写入 stderr。使用结构化错误渲染器的命令在传入 `--json` 时会以 JSON 格式输出错误，而 `alp attach` 等命令仍输出纯文本错误。当 stdout 管道提前关闭（`EPIPE`，例如 `alp ls | head -n 1`）时，命令会正常结束，不会抛出未捕获错误。

## 常见工作流 {#common-workflows}

### 运行 Agent 并等待完成 {#run-an-agent-and-wait-for-completion}

使用 [`alp run`](/docs/reference/cli#alp-run) 以指定的 Provider 和模型启动 Agent，用带 `--json` 的 [`alp wait`](/docs/reference/cli#alp-wait) 确认其进入 `idle`（而非 `permission`、`timeout` 或 `error`），再用 `alp logs` 查看最终输出：

```bash
agent_id=$(alp run --provider codex/gpt-5.4 --no-wait -q "audit error handling in src/api")
status=$(alp wait "$agent_id" --timeout 300 --json | jq -r '.status')
if [ "$status" = "idle" ]; then
  alp logs "$agent_id" --tail 20
else
  echo "Agent stopped with status: $status" >&2
  exit 1
fi
```

### 在独立 worktree 中启动任务 {#launch-work-in-an-isolated-worktree}

使用 [`alp workspace`](/docs/reference/cli#alp-workspace) 基于 `origin/main` 创建一个 worktree 工作区，让 Agent 在不影响当前分支的情况下修改文件，再用 [`alp run`](/docs/reference/cli#alp-run) 在该工作区中启动它：

```bash
ws_id=$(alp workspace create \
  --isolation worktree \
  --path ~/dev/my-app \
  --mode branch-off \
  --new-branch feat/oauth-cleanup \
  --base origin/main \
  -q)

alp run --provider codex --workspace "$ws_id" "simplify OAuth token validation and run focused tests"
```

### 通过 SSH 指向远程主机 {#target-a-remote-host-over-ssh}

通过 SSH 直接连接远程 [`alp daemon`](/docs/reference/cli#alp-daemon)，或使用 [`alp host`](/docs/reference/cli#alp-host) 将其注册为本地 daemon 上的持久化已连接主机：

```bash
alp --host ssh://deploy@build-box ls
alp host add ssh://deploy@build-box --label build-box --meta role=ci
alp host ls --json
```

### 创建周期性定时任务 {#schedule-a-recurring-task}

使用 [`alp schedule`](/docs/reference/cli#alp-schedule) 每 30 分钟启动一个新的 Agent：

```bash
alp schedule create --every 30m --provider codex --cwd ~/dev/my-app "Check CI status and summarize failures"
```
