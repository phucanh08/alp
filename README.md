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

<p align="center">One interface for Claude Code, Codex, Copilot, OpenCode, Pi, Antigravity, Mistral Vibe, and Muse Code agents.</p>

<p align="center">
  <img src="https://paseo.sh/hero-mockup.png" alt="The Paseo app, which Alp extends" width="100%">
  <br><sub>Screenshot from Paseo. Alp keeps this interface and adds the features below.</sub>
</p>

> [!NOTE]
> Alp is a personal fork of [Paseo](https://github.com/getpaseo/paseo), created by Mohamed Boudra. Most of the app, daemon and CLI come from Paseo. To support that work, [sponsor Paseo](https://github.com/sponsors/boudra).
>
> Alp is maintained separately and is not affiliated with Paseo. Report problems with Alp in [this repository](https://github.com/phucanh08/alp/issues).

Alp is an open source agentic development environment for desktop, mobile, web, and CLI. Open the desktop app and work: agents, editor, terminals, diffs, pull requests, and a browser in one window. Run many agents at once, each in its own worktree, on one machine or several. Alp has no store release of its own on mobile: the Paseo app from the App Store or Play Store connects to an Alp daemon.

## What Alp adds

- **UtraCode orchestration:** A Main agent splits work between Claude and Codex Workers, up to three levels deep. You can open any Worker, watch it and steer it. See [docs/utracode.md](docs/utracode.md).
- **Workflows:** Run Markdown workflows or JavaScript scripts that coordinate several agents, save their progress and can resume.
- **Project memory:** Every agent in a project reads the same Markdown notes. See [docs/project-memory.md](docs/project-memory.md).
- **Bots:** Personal assistants with their own chat, memory and task list. See [docs/bot.md](docs/bot.md).
- **Runs beside Paseo:** Alp has its own home folder, port, CLI and desktop app. See [docs/fork-identity.md](docs/fork-identity.md).

## What comes from Paseo

- **Parallel agents:** Run many agents at once, each in its own worktree.
- **Built-in orchestration:** Agents in Alp can create worktrees, launch other agents, and talk to them, across providers.
- **Complete development workflow:** Edit files, review diffs, open pull requests, and run terminals, in split panes you arrange how you want.
- **Self-hosted:** Agents run on your machine with your full dev environment. Use your tools, your configs, and your skills.
- **Multi-provider:** Claude Code, Codex, Copilot, OpenCode, Pi, Antigravity, Mistral Vibe, and Muse Code through the same interface. Pick the right model for each job.
- **Voice control:** Dictate tasks or talk through problems in voice mode. Hands-free when you need it.
- **Cross-device:** Desktop, web, CLI, and the Paseo app on iOS and Android. Start work at your desk, check in from your phone, script it from the terminal.
- **Privacy-first:** No telemetry, tracking, or forced login. Remote access uses an optional end-to-end encrypted relay.

[Run parallel tasks](https://paseo.sh/docs/parallel-development): start agents in separate worktrees, review their diffs, run each app, and check it in the built-in browser.

## Plugins

Plugins run on the daemon and show up in every client you connect, with the same UI on desktop, web,
iOS, and Android. Write a plugin once and it is on your phone.

- **UI:** screens, sidebar items, workspace panels, Command Center items, slash commands, composer pills, attachment sources, timeline items, themes.
- **Agent lifecycle:** change configuration, environment, and MCP servers, answer permissions, follow up when a turn ends.
- **Providers:** add a coding agent as a provider.

Install from the registry with `alp plugin add owner/slug`, or from Git or a local directory.

**[Browse plugins](https://paseo.sh/plugins)** · **[Plugin docs](https://paseo.sh/docs/plugins)**

Plugins run with access to your daemon machine and inside connected clients; install only code you trust.

## Getting Started

Alp runs a local server called the daemon that manages your coding agents. Clients like the desktop app, mobile app, web app, and CLI connect to it.

### Prerequisites

You need at least one agent CLI installed and configured with your credentials:

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
- [Codex](https://github.com/openai/codex)
- [GitHub Copilot](https://github.com/features/copilot/cli/)
- [OpenCode](https://github.com/anomalyco/opencode)
- [Pi](https://pi.dev)
- [Antigravity](https://paseo.sh/docs/supported-providers/antigravity)
- [Mistral Vibe](https://paseo.sh/docs/providers/mistral-vibe)
- [Muse Code](https://paseo.sh/docs/supported-providers/muse-code)
- [fx](https://paseo.sh/docs/supported-providers/fx)
- [Hoplite](https://paseo.sh/docs/supported-providers/hoplite)

Alp also runs Cursor, Gemini CLI, and many other agents. See [Supported providers](https://paseo.sh/docs/supported-providers) for the full list and setup steps.

### Desktop app (recommended)

Download Alp for macOS, Windows or Linux from the [releases page](https://github.com/phucanh08/alp/releases). The app starts its bundled daemon. The macOS builds are not notarized, so macOS may ask you to allow the app the first time you open it.

To build it yourself, run `npm ci` and `npm run build:desktop`.

To connect from your phone, open **Settings → your host → Pair Device**.

### Server

From the repository root, build the CLI and start the daemon.

```bash
npm ci
npm run build:server
node packages/cli/bin/alp
```

Alp starts, then asks whether to enable the end-to-end encrypted relay for device pairing. If you decline, connect directly over TCP, Tailscale, or another VPN. The desktop, mobile, and web apps connect to this daemon like any other host.

Alp follows the Paseo documentation for setup and configuration. Use `alp` where it says `paseo`, port `6868`, and the `~/.alp` folder:

- [Paseo docs](https://paseo.sh/docs)
- [Connectivity guide](https://paseo.sh/docs/connectivity)
- [Configuration reference](https://paseo.sh/docs/configuration)

### Docker

Run the Alp daemon and self-hosted web UI in Docker:

```bash
docker build -f docker/base/Dockerfile -t alp:local .
docker run -d --name alp \
  -p 6868:6868 \
  -e ALP_PASSWORD=change-me \
  -v "$PWD/alp-home:/home/alp" \
  -v "$PWD:/workspace" \
  alp:local
```

Open `http://localhost:6868` after it starts. Extend the base image with the agent CLIs you use, then provide credentials through environment variables or the persistent `/home/alp` volume. See the [Docker documentation](docs/docker.md) for full setup details.

## CLI

Everything you can do in the app, you can do from the terminal.

```bash
alp run --provider claude/opus-4.6 "implement user authentication"
alp run --provider codex/gpt-5.5 --worktree feature-x "implement feature X"

alp ls                           # list running agents
alp attach abc123                # stream live output
alp send abc123 "also add tests" # follow-up task

# run on a remote daemon; --cwd is a path on that host
alp run --host workstation.local:6868 --cwd /workspace "run the full test suite"
```

See the [full CLI reference](https://paseo.sh/docs/cli) for more.

## TypeScript SDK

Build issue integrations, dashboards, and orchestration services with `@alp/client`. The package is in this repository and is not published to npm:

```ts
import { createAlpClient } from "@alp/client";

const client = createAlpClient({ url: "ws://127.0.0.1:6868/ws" });
await client.connect();

const agent = await client.agents.create({
  config: { provider: "codex/gpt-5.5" },
  cwd: "/Users/me/dev/storefront",
  prompt: "Review the current diff and name the riskiest change.",
});

const result = await agent.waitForFinish();
console.log(result.lastMessage);

await client.close();
```

See the [SDK quickstart](https://paseo.sh/docs/sdk/quickstart), [recipes](https://paseo.sh/docs/sdk/recipes), and [API reference](https://paseo.sh/docs/sdk/reference).

## Skills

Skills teach your agent to use Alp to orchestrate other agents.

```bash
npx skills add phucanh08/alp
```

Then use them in any agent conversation:

- `/alp-handoff` — hand off work between agents. For example, plan with Claude, then hand off to Codex to implement.
- `/alp-advisor` — spin up a single agent as an advisor for a second opinion, without delegating the work itself.
- `/alp-committee` — form a committee of two contrasting agents to step back, do root cause analysis, and produce a plan.

## Development

Quick monorepo package map:

- `packages/server`: Alp daemon (agent process orchestration, WebSocket API, MCP server)
- `packages/app`: Expo client (iOS, Android, web)
- `packages/cli`: `alp` CLI for daemon and agent workflows
- `packages/desktop`: Electron desktop app
- `packages/relay`: Relay transport and encryption used by the daemon and clients
- `packages/website`: Paseo website and documentation (`paseo.sh`), kept from upstream

Common commands:

```bash
# run all local dev services
npm run dev

# run individual surfaces
npm run dev:server
npm run dev:app
npm run dev:desktop
npm run dev:website

# build the server stack
npm run build:server

# repo-wide checks
npm run typecheck
```

## Related projects

- [getpaseo/paseo](https://github.com/getpaseo/paseo) — the project Alp is forked from
- [phucanh08/utracode](https://github.com/phucanh08/utracode) — the plugin that Alp's orchestration started from
- [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay) — official distributed relay, written in Elixir
- [paseo-vscode](https://marketplace.visualstudio.com/items?itemName=hinnes.paseo-vscode) — VS Code extension

## License

Apache-2.0. Paseo is copyright Mohamed Boudra. See [LICENSE](LICENSE).
