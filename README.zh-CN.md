<p align="center">
  <img src="packages/website/public/logo.svg" width="64" height="64" alt="Alp logo">
</p>

<h1 align="center">Alp</h1>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/phucanh08/alp/releases">
    <img src="https://img.shields.io/github/v/release/phucanh08/alp?style=flat&logo=github" alt="Latest Alp release">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-Apache--2.0-555" alt="Apache-2.0 license">
  </a>
</p>

<p align="center">Claude Code、Codex、Copilot、OpenCode 和 Pi agents 的统一界面。</p>

<p align="center">
  <img src="https://paseo.sh/hero-mockup.png" alt="Paseo 应用截图" width="100%">
  <br><sub>截图来自 Paseo。</sub>
</p>

> [!NOTE]
> Alp 是 [Paseo](https://github.com/getpaseo/paseo) 的个人 fork，Paseo 由 Mohamed Boudra 创建。大部分应用、daemon 和 CLI 来自 Paseo。Alp 独立维护，与 Paseo 没有隶属关系。
>
> Alp 增加了 UtraCode 编排、工作流、项目记忆和 Bot。详情见[英文 README](README.md)。Alp 的问题请提交到[本仓库](https://github.com/phucanh08/alp/issues)。

在你自己的机器上并行运行 agents。无论在手机上还是桌前，都能推进交付。

- **自托管：** Agents 在你的机器上运行，使用完整的本地开发环境、工具、配置和技能。
- **多提供商：** 通过同一个界面使用 Claude Code、Codex、Copilot、OpenCode 和 Pi。为每个任务选择合适的模型。
- **语音控制：** 在语音模式下口述任务或讨论问题。需要免手操作时很方便。
- **跨设备：** 支持桌面端、Web 和 CLI，在 iOS 和 Android 上使用 Paseo 应用连接。在桌前开始工作，用手机查看进度，也可以从终端脚本化操作。
- **隐私优先**：无遥测、无追踪、不强制登录。远程访问可使用可选的端到端加密中继。

## 快速开始

Alp 会运行一个名为 daemon 的本地服务，用来管理你的 coding agents。桌面 app、移动 app、Web app 和 CLI 等客户端都会连接到它。

### 前置条件

你至少需要安装一个 agent CLI，并用你的凭据完成配置：

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
- [Codex](https://github.com/openai/codex)
- [GitHub Copilot](https://github.com/features/copilot/cli/)
- [OpenCode](https://github.com/anomalyco/opencode)
- [Pi](https://pi.dev)

### 桌面 app（推荐）

从[发布页面](https://github.com/phucanh08/alp/releases)下载 Alp 的 macOS、Windows 或 Linux 版本。应用会启动内置 daemon。macOS 版本未经公证，首次打开时系统可能要求你手动允许。

如需自行构建，请运行 `npm ci` 和 `npm run build:desktop`。

如果要从手机连接，在 Settings 中扫描显示的二维码。

### CLI / 无头模式

在仓库根目录构建 CLI 并启动 Alp。

```bash
npm ci
npm run build:server
node packages/cli/bin/alp
```

Alp 启动后会询问是否启用端到端加密中继以进行设备配对。如果拒绝，可以通过 TCP、Tailscale 或其他 VPN 直接连接。这个方式适合服务器和远程机器。

完整安装和配置见：

- [文档](https://paseo.sh/zh-CN/docs)
- [配置参考](https://paseo.sh/zh-CN/docs/configuration)

## CLI

你能在 app 中完成的事情，也都可以在终端中完成。

```bash
alp run --provider claude/opus-4.6 "implement user authentication"
alp run --provider codex/gpt-5.4 --worktree feature-x "implement feature X"

alp ls                           # 列出正在运行的 agents
alp attach abc123                # 实时流式查看输出
alp send abc123 "also add tests" # 发送后续任务

# 在远程 daemon 上运行
alp --host workstation.local:6868 run "run the full test suite"
```

更多内容见[完整 CLI 参考](https://paseo.sh/zh-CN/docs/cli)。

## Skills

Skills 会教你的 agent 使用 Alp 来编排其他 agents。

```bash
npx skills add phucanh08/alp
```

然后在任意 agent 对话中使用：

- `/alp-handoff` — 在 agents 之间交接工作。例如，先用 Claude 规划，再交给 Codex 实现。
- `/alp-advisor` — 启动单个 agent 作为 advisor，提供第二意见，但不把工作委托出去。
- `/alp-committee` — 组建两个风格互补的 agents，让它们后退一步做根因分析并产出计划。

## 开发

Monorepo 包结构速览：

- `packages/server`：Alp daemon（agent 进程编排、WebSocket API、MCP server）
- `packages/app`：Expo 客户端（iOS、Android、Web）
- `packages/cli`：用于 daemon 和 agent 工作流的 `alp` CLI
- `packages/desktop`：Electron 桌面 app
- `packages/relay`：daemon 和客户端使用的中继传输与端到端加密包
- `packages/website`：营销站点和文档（`paseo.sh`）

常用命令：

```bash
# 运行所有本地开发服务
npm run dev

# 单独运行某个界面
npm run dev:server
npm run dev:app
npm run dev:desktop
npm run dev:website

# 构建 server stack
npm run build:server

# 全仓库检查
npm run typecheck
```

## 相关项目

- [getpaseo/paseo](https://github.com/getpaseo/paseo) — Alp 所 fork 的项目
- [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay) — 官方分布式 relay，使用 Elixir 编写
- [paseo-vscode](https://marketplace.visualstudio.com/items?itemName=hinnes.paseo-vscode) — VS Code 扩展

### 自托管 relay TLS

自托管 relay 默认使用 `ws://`，除非显式启用 TLS。对于 nginx 后面、监听 443 的 relay，可以这样启动 daemon：

```bash
ALP_RELAY_ENDPOINT=127.0.0.1:8080 \
ALP_RELAY_PUBLIC_ENDPOINT=relay.example.com:443 \
ALP_RELAY_USE_TLS=true \
alp daemon start
```

等价配置：

```json
{
  "daemon": {
    "relay": {
      "enabled": true,
      "endpoint": "127.0.0.1:8080",
      "publicEndpoint": "relay.example.com:443",
      "useTls": true
    }
  }
}
```

最小 nginx WebSocket 代理配置：

```nginx
server {
  listen 443 ssl;
  server_name relay.example.com;

  ssl_certificate /etc/letsencrypt/live/relay.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

  location /ws {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
  }
}
```

## License

Apache-2.0。Paseo 版权归 Mohamed Boudra 所有。见 [LICENSE](LICENSE)。
