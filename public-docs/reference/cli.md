---
title: CLI commands
description: Complete reference for Alp CLI commands, flags, defaults, and global options.
nav: CLI commands
order: 70
category: References
---

# CLI commands

Complete reference for Alp CLI commands, subcommands, flags, and defaults. See [The CLI](/docs/cli) for target resolution, output formatting, and multi-agent scripting patterns.

## Agents {#agents}

:::entry[`alp run <prompt>` — Create and start an agent {#alp-run}]
Alias: `alp agent run <prompt>`. Creates an agent with an initial task and waits for completion by default.

| Flag                                | Description                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `--provider <provider>`             | Agent provider, or `provider/model` (for example `codex` or `codex/gpt-5.4`).                                               |
| `--model <model>`                   | Model ID to use for the run.                                                                                                |
| `--thinking <id>`                   | Thinking option ID. List valid IDs with `alp provider models <provider> --thinking`.                                        |
| `--mode <mode>`                     | Provider-specific operational mode (for example `plan`, `default`, `bypass`).                                               |
| `--title <title>`                   | Assign a display title to the agent.                                                                                        |
| `--no-wait`                         | Return immediately without waiting for completion.                                                                          |
| `--workspace <id>`                  | Run in an existing workspace. Cannot be combined with `--new-workspace`.                                                    |
| `--new-workspace <local\|worktree>` | Explicitly create a separate `local` or `worktree` workspace for the run.                                                   |
| `--worktree-mode <mode>`            | Worktree mode: `branch-off`, `checkout-branch`, or `checkout-pr`. Requires `--new-workspace worktree`.                      |
| `--worktree-slug <slug>`            | Managed worktree path slug. Requires `--new-workspace worktree`.                                                            |
| `--new-branch <name>`               | New branch name for `--worktree-mode branch-off`.                                                                           |
| `--base <ref>`                      | Base ref for `--worktree-mode branch-off`. A bare branch resolves remote-first; pass `refs/heads/<name>` for local commits. |
| `--branch <name>`                   | Existing branch for `--worktree-mode checkout-branch`.                                                                      |
| `--pr-number <n>`                   | Pull request or change request number for `--worktree-mode checkout-pr`.                                                    |
| `--forge <forge>`                   | Forge name for `--worktree-mode checkout-pr` when it cannot be inferred.                                                    |
| `--image <path>`                    | Attach an image file to the initial prompt (repeatable).                                                                    |
| `--cwd <path>`                      | Working directory. Defaults to the current directory.                                                                       |
| `--env <key=value>`                 | Set an environment variable for the agent process (repeatable).                                                             |
| `--label <key=value>`               | Add a label to the agent (repeatable).                                                                                      |
| `--wait-timeout <duration>`         | Maximum wait time (for example `30s`, `5m`, `1h`). Default: no limit.                                                       |
| `--output-schema <schema>`          | Return only JSON matching a schema file path or inline JSON schema object. Cannot be combined with `--no-wait`.             |

**Workspace placement order**: `--new-workspace` (cannot be combined with `--workspace`), then `--workspace <id>`, then the calling agent's workspace when `ALP_AGENT_ID` is set (making the new agent its subagent), then `ALP_WORKSPACE_ID`, and finally a new local workspace for `--cwd`.

```bash
alp run --provider codex/gpt-5.4 "fix the flaky test"
alp run --no-wait --workspace ws_123 "review the current diff"
alp run --new-workspace worktree --worktree-mode branch-off --new-branch feat/auth --base origin/main "implement auth"
alp run --output-schema schema.json "extract release notes"
```

:::

:::entry[`alp ls` — List agents {#alp-ls}]
Alias: `alp agent ls`. Lists active, non-archived agents in active workspaces by default.

| Flag                  | Description                                                                       |
| --------------------- | --------------------------------------------------------------------------------- |
| `-a, --all`           | Include archived and background agents. Adds `BACKGROUND` and `ARCHIVED` columns. |
| `-g, --global`        | List agents across all directories and workspaces.                                |
| `--background`        | Include background agents and agents in background workspaces.                    |
| `--label <key=value>` | Filter by exact label match (repeatable).                                         |
| `--thinking <id>`     | Filter by thinking option ID.                                                     |

```bash
alp ls
alp ls -a -g --json
alp ls --background --label team=core
```

:::

:::entry[`alp send <id> [prompt]` — Send a message to an agent {#alp-send}]
Alias: `alp agent send <id> [prompt]`. Sends a follow-up prompt to an existing agent and waits up to 10 minutes for completion unless `--no-wait` is set. Provide exactly one of `[prompt]`, `--prompt`, or `--prompt-file`.

| Flag                                   | Description                                        |
| -------------------------------------- | -------------------------------------------------- |
| `--prompt <text>`                      | Provide the message inline as a flag.              |
| `--prompt-file <path>`                 | Read the message from a UTF-8 text file.           |
| `--image <path>`                       | Attach an image file to the message (repeatable).  |
| `--behavior <queue\|steer\|interrupt>` | Active-turn delivery mode. See defaults below.     |
| `--no-wait`                            | Return immediately without waiting for completion. |

**`--behavior` defaults**:

- When `ALP_AGENT_ID` is set (agent sender): defaults to `steer`, which joins the running turn or falls back to `queue` if the provider cannot steer. Pass `queue` to wait for turn end, or `interrupt` to stop and replace the turn.
- From a human shell: defaults to `interrupt`. Pass `steer` to join the running turn (falls back to `interrupt` if the provider cannot steer), or `queue` to wait for turn end.

```bash
alp send abc123 "now run the tests"
alp send abc123 --behavior queue --no-wait "follow up after this turn"
alp send abc123 --prompt-file review.md --image screenshot.png
```

:::

:::entry[`alp attach <id>` — Stream live agent output {#alp-attach}]
Alias: `alp agent attach <id>`. Prints the agent's existing timeline and streams live updates until `Ctrl+C`. `<id>` accepts a full agent ID or unambiguous prefix. With `--json`, emits one JSON timeline item per line (NDJSON) and prints status notices to stderr.

```bash
alp attach abc123
alp attach abc123 --json
```

:::

:::entry[`alp logs <id>` — View agent activity and timeline {#alp-logs}]
Alias: `alp agent logs <id>`. Displays the curated timeline for an agent. `<id>` accepts a full agent ID or unambiguous prefix.

| Flag              | Description                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `-f, --follow`    | Stream new timeline entries until `Ctrl+C`.                                                                |
| `--tail <n>`      | Show the last `n` entries. Defaults to `10` in follow mode; omitted in one-shot mode returns full history. |
| `--filter <type>` | Filter entries by `tools`, `text`, `errors`, `permissions`, or a timeline type substring.                  |
| `--since <time>`  | Show entries at or after a timestamp (for example `2026-01-01T00:00:00Z`).                                 |

With `--json`, one-shot mode returns `{ agentId, items }` and follow mode streams NDJSON.

```bash
alp logs abc123 --tail 20
alp logs abc123 -f --filter tools
```

:::

:::entry[`alp wait <id>` — Wait for an agent to finish {#alp-wait}]
Alias: `alp agent wait <id>`. Blocks until the agent becomes idle, requests permission, errors, or reaches `--timeout`. Prints the last 5 activity items on `idle` or `timeout`.

| Flag                   | Description                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `--timeout <duration>` | Maximum wait time in seconds or duration syntax (for example `60`, `30s`, `5m`). Default: no limit. |

```bash
alp wait abc123
alp wait abc123 --timeout 60
```

:::

:::entry[`alp inspect <id>` — Inspect an agent {#alp-inspect}]
Alias: `alp agent inspect <id>`. Prints detailed agent metadata: ID, name, provider, model, thinking option, status, archive state, mode, `cwd`, timestamps, last token usage and cost, capabilities, available modes, pending permissions, worktree, and parent agent ID.

```bash
alp inspect abc123
alp inspect abc123 --json
```

:::

:::entry[`alp stop [id]` — Interrupt a running agent {#alp-stop}]
Alias: `alp agent stop [id]`. Interrupts a running agent's active turn. Idle agents are a no-op. Requires `[id]`, `--all`, or `--cwd`.

| Flag           | Description                                                                  |
| -------------- | ---------------------------------------------------------------------------- |
| `--all`        | Interrupt all non-archived running agents on the host.                       |
| `--cwd <path>` | Interrupt all non-archived running agents in `<path>` or its subdirectories. |

```bash
alp stop abc123
alp stop --cwd ~/dev/my-app
alp stop --all
```

:::

:::entry[`alp archive <id>` — Archive an agent {#alp-archive}]
Alias: `alp agent archive <id>`. Soft-deletes an agent and removes it from active listings. `<id>` accepts an ID, prefix, or name. Fails with `AGENT_RUNNING` on a running agent unless `--force` is passed.

| Flag      | Description                                    |
| --------- | ---------------------------------------------- |
| `--force` | Interrupt a running agent before archiving it. |

```bash
alp archive abc123
alp archive abc123 --force
```

:::

:::entry[`alp delete [id]` — Permanently delete an agent {#alp-delete}]
Alias: `alp agent delete [id]`. Interrupts running agents if needed and permanently removes them from daemon history. Requires `[id]`, `--all`, or `--cwd`.

| Flag           | Description                                                               |
| -------------- | ------------------------------------------------------------------------- |
| `--all`        | Delete all agents on the host, including archived agents.                 |
| `--cwd <path>` | Delete all agents (including archived) in `<path>` or its subdirectories. |

```bash
alp delete abc123
alp delete --cwd ~/dev/my-app
```

:::

:::entry[`alp import <id>` — Import a provider session {#alp-import}]
Alias: `alp agent import <id>`. Imports an existing provider session or thread ID as a Alp agent.

| Flag                    | Description                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `--provider <provider>` | Agent provider ID (required).                                                       |
| `--cwd <path>`          | Working directory for providers that require it. Defaults to the current directory. |
| `--label <key=value>`   | Add a label to the imported agent (repeatable).                                     |

```bash
alp import --provider codex --cwd ~/dev/my-app thread_01abc
```

:::

:::entry[`alp agent <open|mode|reload|detach|update>` — Advanced agent operations {#alp-agent}]
Manages additional agent lifecycle actions. `alp agent` also exposes subcommands for every top-level agent command (`ls`, `run`, `import`, `attach`, `logs`, `stop`, `delete`, `send`, `inspect`, `wait`, `archive`).

| Subcommand                   | Flags and behavior                                                                                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alp agent open <agent-id>`  | Open an existing agent in Alp Desktop. `--server <server-id>` overrides the local daemon server ID.                                                                                                    |
| `alp agent mode <id> [mode]` | Switch an agent's operational mode. Pass `--list` to display available modes instead of changing it.                                                                                                   |
| `alp agent reload <id>`      | Restart the underlying provider process for an agent (accepts ID, prefix, or name).                                                                                                                    |
| `alp agent detach <id>`      | Make a subagent independent without stopping or moving it (accepts ID, prefix, or name).                                                                                                               |
| `alp agent update <id>`      | Update metadata (`--name <name>`, `--label <label>`, repeatable or comma-separated) or runtime thinking level (`--thinking <id>`). Do not combine `--thinking` with `--name` or `--label` in one call. |

```bash
alp agent open abc123
alp agent mode abc123 --list
alp agent mode abc123 plan
alp agent reload abc123
alp agent detach abc123
alp agent update abc123 --name "API refactor" --label area=api
alp agent update abc123 --thinking high
```

:::

## Workspaces, projects, and scripts {#workspaces-projects-and-scripts}

:::entry[`alp workspace <create|ls|rename|archive|setup>` — Manage workspaces {#alp-workspace}]
Creates, lists, renames, sets up, and archives workspaces.

| Subcommand                                    | Description                                                                               |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `alp workspace create`                        | Create a workspace backed by a managed directory, local directory, or git worktree.       |
| `alp workspace ls`                            | List active workspaces. Pass `--background` to include background workspaces.             |
| `alp workspace rename <workspace-id> [title]` | Set a workspace title, or pass `--reset` to revert to the branch or directory name.       |
| `alp workspace archive <workspace-id>`        | Archive a workspace and its sessions. Pass `--force` to proceed despite archive warnings. |
| `alp workspace setup <workspace-id>`          | Allow and run workspace setup for a workspace.                                            |

**`workspace create` flags**:

| Flag                                     | Description                                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--isolation <local\|worktree\|managed>` | Backing isolation. Defaults to `managed` when `--path`, `--project`, and worktree options are all omitted; required when any of them are provided. |
| `--path <path>`                          | Local directory or source git checkout (default: current directory). Forbidden with `--isolation managed`.                                         |
| `--project <id>`                         | Existing project ID to own the workspace. Forbidden with `--isolation managed`.                                                                    |
| `--title <title>`                        | User-visible workspace title.                                                                                                                      |
| `--mode <mode>`                          | Worktree mode: `branch-off` (default), `checkout-branch`, or `checkout-pr`. Requires `--isolation worktree`.                                       |
| `--worktree-slug <slug>`                 | Managed worktree path slug. Requires `--isolation worktree`.                                                                                       |
| `--new-branch <name>`                    | New branch name for `--mode branch-off`.                                                                                                           |
| `--base <ref>`                           | Base ref for `--mode branch-off`. A bare branch resolves remote-first; use `refs/heads/<name>` for local commits.                                  |
| `--branch <name>`                        | Existing branch for `--mode checkout-branch` (required in that mode).                                                                              |
| `--pr-number <n>`                        | Pull request or change request number for `--mode checkout-pr` (required in that mode).                                                            |
| `--forge <forge>`                        | Forge for `--mode checkout-pr` (defaults to the source checkout's forge).                                                                          |
| `--background`                           | Hide the workspace from default listings and the sidebar. Visibility is fixed at creation.                                                         |
| `--no-background`                        | Force a visible workspace instead of inheriting background visibility from a calling agent.                                                        |

```bash
alp workspace create
alp workspace create --isolation local --path ~/dev/my-app --title main
alp workspace create --isolation worktree --path ~/dev/my-app --mode branch-off --new-branch feat/auth --base origin/main
alp workspace ls --background
alp workspace rename ws_123 "Auth rework"
alp workspace archive ws_123
```

:::

:::entry[`alp project <create|ls|rename|delete>` — Manage projects {#alp-project}]
Registers and manages project roots on the selected daemon.

| Subcommand                               | Flags and behavior                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alp project create [path]`              | Register a directory as a project. Defaults to the current directory (pass a daemon-local path when using `--host`).                                                                                               |
| `alp project ls`                         | List projects known to the daemon.                                                                                                                                                                                 |
| `alp project rename <project-id> [name]` | Set a custom project display name, or pass `--reset` to revert to the directory name.                                                                                                                              |
| `alp project delete <project-id>`        | Archive active workspaces, dispose Alp-managed worktrees, and remove the project without deleting the project directory. Exits `1` with `PROJECT_REMOVE_BLOCKED` on workspace warnings unless `--force` is passed. |

```bash
alp project create ~/dev/my-app
alp project ls
alp project rename prj_0123456789abcdef "My app"
alp project delete prj_0123456789abcdef --force
```

:::

:::entry[`alp clone <repo>` — Clone a repository into a workspace {#alp-clone}]
Clones a GitHub `owner/repo` shorthand or full git remote URL into a target parent directory and registers it as a Alp workspace.

| Flag                      | Description                                                 |
| ------------------------- | ----------------------------------------------------------- |
| `--dir <path>`            | Parent directory to clone into (required).                  |
| `--protocol <https\|ssh>` | Transport protocol for `owner/repo` shorthand repositories. |

```bash
alp clone getpaseo/paseo --dir ~/dev --protocol ssh
```

:::

:::entry[`alp script <ls|start|stop>` — Manage workspace scripts {#alp-script}]
Lists, starts, and stops scripts and services configured in a workspace's `alp.json`.

| Subcommand                | Description                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `alp script ls`           | List configured scripts with lifecycle, supervised terminal ID, service port, local URL (`http://localhost:<port>`), and health. |
| `alp script start <name>` | Start a configured script through Alp's managed launcher.                                                                        |
| `alp script stop <name>`  | Stop a running script through its supervised terminal.                                                                           |

**Shared selection flags**:

| Flag                         | Description                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `--cwd <path>`               | Workspace directory. Defaults to the current directory.                      |
| `--workspace <workspace-id>` | Explicit workspace ID (required when multiple workspaces share a directory). |

```bash
alp script ls --workspace ws_123
alp script start web
alp script stop web
```

:::

:::entry[`alp terminal <ls|create|kill|capture|send-keys>` — Manage workspace terminals {#alp-terminal}]
Creates, lists, reads, drives, and kills workspace-scoped PTY terminals.

| Subcommand                                       | Flags and behavior                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp terminal ls`                                | List terminals. `--all` lists across all workspaces (conflicts with `--cwd` and `--workspace`); `--workspace <id>` filters by workspace; `--cwd <path>` filters by directory.         |
| `alp terminal create`                            | Create a terminal. `--workspace <id>` sets the owning workspace; `--cwd <path>` sets the process directory (defaults to the workspace directory); `--name <name>` names the terminal. |
| `alp terminal kill <terminal-id>`                | Kill a terminal by ID, ID prefix, or name.                                                                                                                                            |
| `alp terminal capture <terminal-id>`             | Capture output lines. `--start <n>`, `--end <n>`, `-S, --scrollback` (start from beginning of scrollback), `--ansi` (preserve ANSI escape codes), `--json`.                           |
| `alp terminal send-keys <terminal-id> <keys...>` | Send key tokens (`Enter`, `C-c`, `Up`, and so on) or text. `-l, --literal` sends raw text without interpreting special tokens; `--json`.                                              |

```bash
alp terminal create --workspace ws_123 --name Development
alp terminal send-keys term_1 -l "npm test"
alp terminal send-keys term_1 Enter
alp terminal capture term_1 --scrollback
alp terminal kill term_1
```

:::

## Schedules and heartbeats {#schedules-and-heartbeats}

:::entry[`alp schedule <create|ls|inspect|logs|pause|resume|run-once|update|delete>` — Manage schedules {#alp-schedule}]
Manages recurring cron schedules that start a fresh agent on every run. Run workspaces are archived when each run ends by default; pass `--no-archive-on-finish` to `create` or `update` to [keep subsequent run workspaces](/docs/schedules#keep-run-workspaces) active (the **Archive on finish** option in the app).

| Subcommand                     | Description                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| `alp schedule create <prompt>` | Create a new-agent schedule.                                                           |
| `alp schedule ls`              | List new-agent schedules. Pass `--all` to include schedules targeting existing agents. |
| `alp schedule inspect <id>`    | Show schedule configuration and run summary.                                           |
| `alp schedule logs <id>`       | Show recent runs and output for a schedule.                                            |
| `alp schedule pause <id>`      | Pause an active schedule.                                                              |
| `alp schedule resume <id>`     | Resume a paused schedule.                                                              |
| `alp schedule run-once <id>`   | Trigger one immediate run without changing the schedule's cadence.                     |
| `alp schedule update <id>`     | Update an existing schedule in place.                                                  |
| `alp schedule delete <id>`     | Permanently delete a schedule.                                                         |

**`schedule create` and `schedule update` flags**:

| Flag                      | Availability       | Description                                                                           |
| ------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `--every <duration>`      | `create`, `update` | Cron-compatible cadence preset (for example `5m`, `1h`). Compiled to five-field cron. |
| `--cron <expr>`           | `create`, `update` | Five-field cron expression.                                                           |
| `--timezone <iana>`       | `create`, `update` | IANA time zone for cron cadence (default `UTC`). Requires `--cron` on `update`.       |
| `--name <name>`           | `create`, `update` | Schedule name. On `update`, an empty string clears the name.                          |
| `--prompt <text>`         | `update`           | Replace the schedule prompt.                                                          |
| `--provider <provider>`   | `create`, `update` | Provider, or `provider/model` (for example `codex/gpt-5.4`).                          |
| `--model <model>`         | `update`           | Model ID for new-agent target.                                                        |
| `--mode <mode>`           | `create`, `update` | Provider-specific operational mode.                                                   |
| `--thinking <id>`         | `create`           | Thinking option ID for new-agent runs.                                                |
| `--cwd <path>`            | `create`, `update` | Working directory (default: current directory; required with `--host`).               |
| `--run-now`               | `create`           | Start one immediate run on creation.                                                  |
| `--archive-on-finish`     | `create`, `update` | Archive each run's workspace when the run ends (default).                             |
| `--no-archive-on-finish`  | `create`, `update` | Keep each run's workspace and agent active (**Archive on finish** off).               |
| `--max-runs <n>`          | `create`, `update` | Maximum number of runs.                                                               |
| `--no-max-runs`           | `update`           | Clear the max-runs limit.                                                             |
| `--expires-in <duration>` | `create`, `update` | Relative time to live (for example `10h`).                                            |
| `--no-expires-in`         | `update`           | Clear the expiration time.                                                            |

```bash
alp schedule create --every 30m --name overnight-refactor --provider codex/gpt-5.4 --cwd ~/dev/my-app --max-runs 16 --expires-in 10h "Continue the refactor."
alp schedule create --cron "0 9 * * 1-5" --timezone America/New_York --no-archive-on-finish --cwd ~/dev/my-app "Triage overnight CI failures."
alp schedule update sched_123 --every 10m --no-max-runs
```

:::

:::entry[`alp heartbeat <create|update|delete>` — Manage agent heartbeats {#alp-heartbeat}]
Creates, updates, or deletes recurring cron prompts sent back into the calling agent's own conversation. Requires `ALP_AGENT_ID` (must run inside a Alp agent). Heartbeats require a raw five-field `--cron` expression and do not support `--every`.

| Subcommand                      | Flags and behavior                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `alp heartbeat create <prompt>` | `--cron <expr>` (required), `--timezone <iana>`, `--name <name>`, `--max-runs <n>`, `--expires-in <duration>`. |
| `alp heartbeat update <id>`     | `--cron <expr>` (required), `--timezone <iana>`. Changes cadence only; target and prompt stay fixed.           |
| `alp heartbeat delete <id>`     | Delete a heartbeat owned by the calling agent.                                                                 |

```bash
alp heartbeat create --cron "*/20 * * * *" --name build-watch "Check CI status and report blockers."
alp heartbeat update hb_123 --cron "*/10 * * * *"
alp heartbeat delete hb_123
```

:::

## Daemon and server {#daemon-and-server}

:::entry[`alp onboard` — Run first-time setup {#alp-onboard}]
Runs first-time setup, persists configuration, starts the local daemon (or reloads if already running), and prints pairing instructions. Running bare `alp` (or `alp --relay` / `alp --no-relay`) invokes `alp onboard`. Running `alp <directory>` opens Alp Desktop at that directory instead. Local-only (rejects `--host`).

| Flag                             | Description                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--home <path>`                  | Local daemon home (default `~/.alp`).                                                                                                                                                                                                |
| `--listen <listen>`              | Listen target (`host:port`, port, or Unix socket path). Cannot be combined with `--port`.                                                                                                                                            |
| `--port <port>`                  | TCP port to listen on (default `6868`). Cannot be combined with `--listen`.                                                                                                                                                          |
| `--relay`                        | Enable relay connection without prompting.                                                                                                                                                                                           |
| `--no-relay`                     | Disable relay connection and skip pairing output.                                                                                                                                                                                    |
| `--no-mcp`                       | Set legacy `daemon.mcp.enabled` to `false`. Ignored if `daemon.tools.enabled` is explicitly `true` (set `daemon.tools.enabled: false` directly instead). Does not disable the external HTTP MCP server (`daemon.mcpServer.enabled`). |
| `--hostnames <hosts>`            | Allowed hostnames (comma-separated, for example `"myhost,.example.com"`, or `"true"` for any).                                                                                                                                       |
| `--timeout <seconds>`            | Maximum time to wait for daemon readiness (default `600`).                                                                                                                                                                           |
| `--voice <ask\|enable\|disable>` | Voice feature setup mode (default `ask`; non-TTY defaults to disabled).                                                                                                                                                              |

```bash
alp onboard --port 6868 --no-relay
alp ~/dev/my-app
```

:::

:::entry[`alp daemon <start|run|stop|status|restart|reload|pair|config|set-password>` — Manage the daemon {#alp-daemon}]
Controls local and remote Alp daemons. Root aliases exist for `alp start`, `alp status`, `alp restart`, `alp reload`, and `alp pair` (root `alp run` and `alp stop` remain agent commands).

| Subcommand                            | Scope             | Flags and behavior                                                                                                                                                                                                                                                               |
| ------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp daemon start`                    | Local (`--home`)  | Start a managed background daemon from `config.json`. Ignores inherited daemon-setting env overrides (`PORT`, `ALP_LISTEN`, relay, voice, web UI). `--timeout <seconds>` sets the readiness deadline (default `600`).                                                            |
| `alp daemon run`                      | Local (`--home`)  | Run the daemon in the foreground for deployments, honoring environment overrides such as `ALP_LISTEN` and `ALP_RELAY_ENABLED`. Returns `already_running` if a live supervisor owns the home.                                                                                     |
| `alp daemon stop`                     | Local or `--host` | Stop the daemon. `--timeout <seconds>` (default `15`), `--force` (local `--home` only; permits forced process-tree cleanup; cannot combine with `--keep-terminals`), `--keep-terminals` (leave terminals running for the next daemon), `--kill-timeout <seconds>` (default `3`). |
| `alp daemon status`                   | Local or `--host` | Report local supervisor state, published endpoint, configured listen address, and RPC reachability.                                                                                                                                                                              |
| `alp daemon restart`                  | Local or `--host` | Request a replacement worker from the existing supervisor while retaining launch arguments. `--timeout <seconds>` (default `600`), `--kill-terminals` (close terminals instead of preserving them).                                                                              |
| `alp daemon reload`                   | Local or `--host` | Validate and apply runtime-safe `config.json` changes without restarting. Reports `appliedPaths`, `restartRequiredPaths`, and `overrideControlledPaths`.                                                                                                                         |
| `alp daemon pair`                     | Local or `--host` | Print the pairing QR code, link, and relay connection URI. Fails with `RELAY_DISABLED` when relay is off unless `--relay` is passed.                                                                                                                                             |
| `alp daemon config <get\|set\|unset>` | Local (`--home`)  | Read or edit `config.json` and reload if running: `get [path]`, `set <path> <value>` (`--string` prevents JSON parsing), `unset <path>`. Sensitive keys are redacted in `get`.                                                                                                   |
| `alp daemon set-password`             | Local (`--home`)  | Set or change the daemon password interactively. Pass `--remove` to clear it.                                                                                                                                                                                                    |

```bash
alp daemon config set daemon.listen 127.0.0.1:6799 --home ~/alp-test
alp daemon start --home ~/alp-test
ALP_LISTEN=127.0.0.1:6799 ALP_RELAY_ENABLED=false alp daemon run --home ~/alp-test
alp daemon reload
alp daemon restart --kill-terminals
alp daemon stop --keep-terminals
alp daemon pair --relay
```

:::

## Connected hosts and access {#connected-hosts-and-access}

:::entry[`alp host <ls|add|inspect|update|enable|disable|rm>` — Manage connected hosts {#alp-host}]
Manages remote daemon connections saved on the selected daemon. Targets are addressed by `registrationId`, not by label. Credentials are omitted from JSON output.

| Subcommand                           | Flags and behavior                                                                                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp host ls`                        | List saved host registrations, including disabled and failed entries.                                                                                                                                                                   |
| `alp host add <connection>`          | Save a host connection (TCP/`host:port`, `ws://`/`wss://`, socket/pipe, `ssh://`, or relay/pairing URL). `--label <name>`, `--meta <key=value>` (repeatable).                                                                           |
| `alp host inspect <registration-id>` | Show safe connection details, status, and recovery guidance.                                                                                                                                                                            |
| `alp host update <registration-id>`  | Update registration fields: `--label <name>`, `--connection <connection>`, `--replace-identity` (accept a changed destination identity), `--meta <key=value>` (repeatable; replaces supplied keys), `--remove-meta <key>` (repeatable). |
| `alp host enable <registration-id>`  | Enable a disabled host registration.                                                                                                                                                                                                    |
| `alp host disable <registration-id>` | Disable a host registration without removing it.                                                                                                                                                                                        |
| `alp host rm <registration-id>`      | Remove a saved registration. Running agents and workspaces on that host continue running.                                                                                                                                               |

```bash
alp host add 'ssh://deploy@build-box' --label build-box --meta team=infra
alp host ls --json
alp host update hst_123 --connection 'ssh://deploy@new-box' --replace-identity
alp host rm hst_123
```

:::

:::entry[`alp access <status|protect|invite|ls|revoke>` — Manage daemon access control {#alp-access}]
Turns daemon protection on or off and manages accounts, paired devices, and single-use invitations. Works against a running daemon or directly against `alp.db` when the local daemon is stopped.

| Subcommand               | Flags and behavior                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alp access status`      | Show whether the daemon is open or protected and which account you are using.                                                                                                                                                              |
| `alp access protect`     | Require paired devices or invitations. `--off` turns protection off; `--relay-only` leaves direct connections open and protects relay connections only. Does not remove a daemon password.                                                 |
| `alp access invite`      | Create a single-use invitation. `--account <name>` invites a new person; `--add-device <accountId>` adds a device to an existing account; `--role <collaborator\|owner>` (default `collaborator`); `--expires <duration>` (default `24h`). |
| `alp access ls`          | List accounts, paired devices, and pending invitations.                                                                                                                                                                                    |
| `alp access revoke <id>` | Revoke an account (`acc_`), device (`cred_`), or invitation (`inv_`). Disconnects active sessions immediately.                                                                                                                             |

```bash
alp access protect
alp access invite --account Alex --role collaborator --expires 1h
alp access invite --add-device owner
alp access ls
alp access revoke cred_123
```

:::

:::entry[`alp permit <ls|allow|deny>` — Manage permission requests {#alp-permit}]
Lists, approves, or denies pending tool-permission requests from agents.

| Subcommand                          | Flags and behavior                                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp permit ls`                     | List all pending permission requests across agents.                                                                                                        |
| `alp permit allow <agent> [req_id]` | Approve a request. `--all` approves all pending requests for `<agent>`; `--input <json>` passes modified tool input parameters.                            |
| `alp permit deny <agent> [req_id]`  | Deny a request. `--all` denies all pending requests for `<agent>`; `--message <msg>` provides a denial reason; `--interrupt` stops the agent after denial. |

```bash
alp permit ls
alp permit allow abc123 --all
alp permit deny abc123 req_456 --message "Do not push directly" --interrupt
```

:::

## Providers, usage, and plugins {#providers-usage-and-plugins}

:::entry[`alp provider <ls|models|diagnostic>` — Inspect agent providers {#alp-provider}]
Inspects configured agent providers, available models, and daemon runtime diagnostics.

| Subcommand                           | Flags and behavior                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `alp provider ls`                    | List configured providers and availability status.                                                                               |
| `alp provider models <provider>`     | List models for a provider. Pass `--thinking` to include thinking option IDs per model.                                          |
| `alp provider diagnostic <provider>` | Report configured command, daemon `PATH` and shell, matching binaries, resolved path, version, model count, and provider status. |

```bash
alp provider ls
alp provider models codex --thinking
alp provider diagnostic claude --json
```

:::

:::entry[`alp usage [ls|inspect]` — Show account usage reports {#alp-usage}]
Shows account quotas and balances reported by the host's usage sources. Bare `alp usage` is equivalent to `alp usage ls`. Uses the host's five-minute cache unless `--refresh` is passed.

| Subcommand                      | Flags and behavior                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp usage ls`                  | List account usage reports. `--agent <id>` selects the account quota associated with that agent (not token consumption); `--refresh` bypasses the cache.                                    |
| `alp usage inspect <report-id>` | Show the complete report for an exact opaque Report ID, including reset times, balances, plan details, and login errors. `--refresh` bypasses the cache. Cannot be combined with `--agent`. |

```bash
alp usage
alp usage ls --agent abc123 --refresh
alp usage inspect claude:default --json
```

:::

:::entry[`alp plugin <init|ls|logs|install|update|reload|enable|disable|require|unrequire|remove>` — Manage plugins {#alp-plugin}]
Scaffolds and manages trusted, unsandboxed plugins on a daemon. `install` has the alias `add`.

| Subcommand                    | Flags and behavior                                                                                                                                                                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alp plugin init <directory>` | Scaffold a typecheckable local plugin. `--id <id>` sets the manifest ID (defaults to directory name); `--server-only` omits client UI files and React dependencies.                                                                                               |
| `alp plugin ls [id]`          | List configured plugins (or one plugin by ID) without contacting remote sources.                                                                                                                                                                                  |
| `alp plugin logs <id>`        | Show recent daemon-side stdout and stderr for a plugin.                                                                                                                                                                                                           |
| `alp plugin install <source>` | Alias `add`. Trust and install from registry (`owner/slug`), local directory (`./plugin`), Git (`git:owner/repo` or URL, optional `:subdir`), or `npm:`. `--id <id>` overrides the runtime ID; `--ref <ref>` pins a Git ref; `--path <path>` sets a subdirectory. |
| `alp plugin update [id]`      | Review and apply updates. `--all` checks all plugins; `--check` lists updates without installing; `--yes` applies without prompting; `--ref <ref>` applies a Git ref; `--version <version>` applies an npm version, tag, or range.                                |
| `alp plugin reload <id>`      | Stop and restart a plugin, waiting behind queued plugin work.                                                                                                                                                                                                     |
| `alp plugin enable <id>`      | Enable a disabled plugin.                                                                                                                                                                                                                                         |
| `alp plugin disable <id>`     | Disable a plugin without removing its configuration.                                                                                                                                                                                                              |
| `alp plugin require <id>`     | Mark a plugin as required for the daemon to start and stay running. Pass `--offline` to edit local `config.json` directly when the daemon is stopped.                                                                                                             |
| `alp plugin unrequire <id>`   | Clear the required flag from a plugin. Pass `--offline` when the local daemon is stopped.                                                                                                                                                                         |
| `alp plugin remove <id>`      | Remove a plugin's configuration from the daemon.                                                                                                                                                                                                                  |

```bash
alp plugin init ./my-plugin --server-only
alp plugin install owner/slug
alp plugin update --all --check
alp plugin require my-plugin --offline
```

:::

:::entry[`alp hooks <agent> <event>` — Report terminal agent activity {#alp-hooks}]
Reports terminal agent lifecycle events back to the daemon for terminal activity indicators. Reads `ALP_TERMINAL_ID`, `ALP_ACTIVITY_TOKEN`, and `ALP_TERMINAL_ACTIVITY_URL` from the environment (plus optional event JSON on stdin) and exits silently when those variables are unset.

```bash
alp hooks claude stop
```

:::

## Alp Hub {#hub}

:::entry[`alp hub <login|init|connect|status|disconnect|permissions|projects|export|deploy|run|logout>` — Manage Alp Hub {#paseo-hub}]
Authenticates with Alp Hub, enrolls daemons, manages daemon permissions, and exports, deploys, or runs Hub triggers.

| Subcommand                                  | Flags and behavior                                                                                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alp hub login [origin]`                    | Open the Hub approval page and store an organization-scoped CLI credential under `ALP_HOME`.                                                                                                                                                           |
| `alp hub init`                              | Interactive TTY wizard that signs in, connects the daemon, and writes a starter trigger under `.alp/triggers/`.                                                                                                                                        |
| `alp hub connect [origin]`                  | Enroll the selected daemon with a Hub. `--api-key <secret>`, `--permission <permission...>` (grant daemon permissions during enrollment).                                                                                                              |
| `alp hub status`                            | Show the selected daemon's current Hub relationship.                                                                                                                                                                                                   |
| `alp hub disconnect`                        | Disconnect the daemon from its Hub. `--force` removes local authority without notifying the Hub.                                                                                                                                                       |
| `alp hub permissions <list\|grant\|revoke>` | `list` shows granted daemon permissions; `grant <permission>` and `revoke <permission>` update them (for example `hub.execute`).                                                                                                                       |
| `alp hub projects`                          | List legacy projects in the authenticated organization. `--hub <origin>`, `--api-key <secret>`.                                                                                                                                                        |
| `alp hub export [directory]`                | Export active Hub triggers as one YAML file per trigger (default directory: `.alp/triggers`). `--hub <origin>`, `--api-key <secret>`, `--force` (overwrite differing files).                                                                           |
| `alp hub deploy`                            | Validate and install `.alp/triggers/*.yml` from the repository root. `--dry-run` validates without installing; `-p, --project <slug>` deploys a legacy project bundle; `--hub <origin>`, `--api-key <secret>`.                                         |
| `alp hub run [trigger] [prompt]`            | Dispatch a `manual.run` trigger. `-i, --input <name=value>` (repeatable), `--prompt-file <path>`, `--actor <name>` (default `alp-cli`), `--delivery-key <key>` (idempotent retry key), `-p, --project <slug>`, `--hub <origin>`, `--api-key <secret>`. |
| `alp hub logout`                            | Remove the stored Hub CLI login. `--disconnect-daemon` also disconnects a daemon on the same Hub; `--force` removes daemon authority without notifying the Hub.                                                                                        |

**Destination and credential precedence**: origin resolves from `[origin]` / `--hub`, then `ALP_HUB_URL`, then the active stored login, then `https://hub.paseo.sh`. Credentials resolve from `--api-key`, then `ALP_HUB_API_KEY`, then a stored login matching the exact origin.

```bash
alp hub login
alp hub connect --permission hub.execute
alp hub deploy --dry-run
alp hub run deploy -i environment=staging "ship the hotfix"
```

:::

## Global options {#global-options}

Global options can be placed before or after the command name.

| Flag                               | Default  | Description                                                                                                                                               |
| ---------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-v, --version`                    | —        | Print the CLI version and exit.                                                                                                                           |
| `-o, --format <table\|json\|yaml>` | `table`  | Output format: `table`, `json`, or `yaml`.                                                                                                                |
| `--json`                           | `false`  | Alias for `--format json`.                                                                                                                                |
| `-q, --quiet`                      | `false`  | Minimal output (IDs only).                                                                                                                                |
| `--no-headers`                     | `false`  | Omit table header rows.                                                                                                                                   |
| `--no-color`                       | `false`  | Disable ANSI colors in terminal output.                                                                                                                   |
| `--host <host>`                    | —        | Explicit daemon endpoint (`host:port`, `ws://`/`wss://`, Unix socket, Windows pipe, `ssh://`, or pairing offer URL). Overrides `ALP_HOST` and `ALP_HOME`. |
| `--home <path>`                    | `~/.alp` | Local daemon home directory. Overrides `ALP_HOME` and `ALP_HOST`.                                                                                         |

Passing both `--home` and `--host`, conflicting duplicates of either flag, or setting both `ALP_HOME` and `ALP_HOST` without a CLI flag fails with `TARGET_AMBIGUOUS`. Local-only commands (`onboard`, `start`, `daemon run`, `daemon config`, `daemon set-password`) reject `--host` and ignore `ALP_HOST`.
