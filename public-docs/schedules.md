---
title: Schedules & heartbeats
description: Run new agent sessions on a cron schedule or wake an existing agent session with a heartbeat.
nav: Schedules & heartbeats
order: 14
category: Features
---

# Schedules & heartbeats

A **schedule** starts a new agent session on a cron cadence: at a set time, run a saved prompt in a project or directory with saved agent settings. A **heartbeat** sends a recurring prompt back into one existing agent session so it can check progress and continue the same conversation.

Both run on a time cadence. To trigger agents from external events such as GitHub comments, Linear issues, Slack or Discord mentions, or webhooks, use [Alp Hub](/docs/hub).

## Schedules vs heartbeats

Both share the same cron engine, with different scopes and controls:

- **Schedules** support full lifecycle controls across the app, chat, CLI, and MCP: inspect, pause, resume, run once, update, and delete.
- **Heartbeats** stay intentionally narrow so a running job cannot silently change into a different task or target another agent. Over MCP you can only create or delete a heartbeat (to change one, delete it and create a new one). From the CLI you can also update its cron cadence and time zone, while its target session and prompt stay fixed.

## Common uses

- **Daily triage:** start a fresh agent session every weekday morning to scan issues, PRs, and failing checks.
- **Maintenance sweeps:** refresh dependencies, audit documentation, or clean stale branches on a recurring schedule.
- **Build babysitting:** keep one agent session checking CI, EAS, Docker, or release builds until they pass.
- **Self-waking heartbeats:** have a running agent wake itself periodically to verify state and continue long-running work.

## Create and manage from the app or chat

In the app, open the **Schedules** view to create and manage schedules with a project, isolation choice, agent settings, cron cadence, and prompt. Heartbeats for a running agent session appear in the heartbeats pill above its composer.

You can also ask any agent with Alp tools enabled to manage schedules and heartbeats in chat through [`create_schedule`](/docs/reference/mcp#create_schedule) and [`create_heartbeat`](/docs/reference/mcp#create_heartbeat):

- "Every weekday at 9am, triage new GitHub issues and PRs and summarize what needs attention."
- "Check the release build every 5 minutes until it passes, and fix the cause if it fails."
- "Keep working on this refactor. Wake yourself every 20 minutes and continue where you left off."

The agent chooses the cadence, settings, and prompt from your request and reports back. You can also ask it to pause, run once, update, or delete an existing schedule.

## Create and manage from the CLI

Use [`alp schedule`](/docs/reference/cli#alp-schedule) on headless machines and in scripts.

Watch a release build every 5 minutes, stopping after 24 runs:

```bash
alp schedule create \
  --every 5m \
  --name build-watch \
  --provider claude/opus-4.7 \
  --cwd ~/dev/my-app \
  --max-runs 24 \
  "Check the release build. If it failed, inspect logs, fix the cause, and rerun."
```

Run weekday morning triage at 9:00 AM in New York across daylight saving time changes:

```bash
alp schedule create \
  --cron "0 9 * * 1-5" \
  --timezone America/New_York \
  --name morning-triage \
  --provider codex/gpt-5.5 \
  --cwd ~/dev/my-app \
  "Review overnight CI failures and summarize anything urgent."
```

Inspect and control existing schedules:

```bash
alp schedule ls
alp schedule inspect <id>
alp schedule pause <id>
alp schedule resume <id>
alp schedule run-once <id>
alp schedule delete <id>
```

Inside a running Alp agent session, manage a heartbeat for that same conversation with [`alp heartbeat`](/docs/reference/cli#alp-heartbeat):

```bash
alp heartbeat create \
  --cron "*/20 * * * *" \
  --name heartbeat \
  "Check the current task state and continue with the next useful step."

alp heartbeat update <id> --cron "*/10 * * * *"
alp heartbeat delete <id>
```

Heartbeat CLI commands require `ALP_AGENT_ID`, which Alp sets automatically inside agent sessions, and require a raw `--cron` expression.

When targeting a remote daemon, prefix commands with `alp --host <target> schedule ...` and pass `--cwd` explicitly so the daemon does not assume your local working directory exists remotely.

## Cadence and time zones

Cron is the canonical cadence format (`--cron "<5-field expr>"`). For new-agent schedules, `--every <duration>` accepts common presets such as `5m` or `1h` and compiles them to cron rather than storing a rolling interval anchored to creation time.

Schedules default to UTC. Pass `--timezone <IANA>` (for example `America/New_York`) to evaluate cron fields in a local wall-clock time zone. Alp stores `nextRunAt` as a UTC instant computed from that time zone so recurring runs stay at the same local time across daylight saving time transitions.

Schedules wait for the next matching cron tick by default. Pass `--run-now` on creation to start one immediate run.

## Keep run workspaces {#keep-run-workspaces}

Each schedule run creates a workspace. **Archive on finish** is on by default: when the run ends, Alp archives that workspace and its agent session, and removes a Alp-managed worktree once its last active workspace is archived.

To keep run workspaces active until you archive them yourself, turn off **Archive on finish**:

- **In the app:** open the schedule in the **Schedules** view, turn off **Archive on finish**, and save.
- **In the CLI:** pass `--no-archive-on-finish` to `alp schedule create` or `alp schedule update`.
- **Over MCP:** pass `archiveOnFinish: false` to [`create_schedule`](/docs/reference/mcp#create_schedule) or `update_schedule`.

Runs that fail before creating an agent session are still cleaned up. With **Project directory** isolation, archiving the workspace leaves the project directory untouched.

The persisted field is `target.config.archiveOnFinish` (boolean, defaults to `true`). Heartbeats reuse an existing session and do not have this option.
