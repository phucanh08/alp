---
title: The CLI
description: Target daemons, workspaces, and agents from the terminal, format machine-readable output, and script multi-agent workflows with the Alp CLI.
nav: The CLI
order: 30
category: Automate
---

# The CLI

`alp` is the command-line interface to a Alp daemon. Use it to run and monitor agents from a terminal, write shell scripts, and let coding agents orchestrate other agents.

Running `alp` with no arguments starts onboarding (`alp onboard`). Passing an existing directory path such as `alp .` or `alp ~/dev/my-app` opens that directory in Alp Desktop. Run `alp --help` or `alp <command> --help` for inline usage, or use the [CLI commands reference](/docs/reference/cli) for every command and flag.

```bash
alp ls                                        # List active agents
alp run --provider codex "fix the flaky test" # Start an agent and wait for it
alp logs <agent-id> --tail 20                 # Read curated timeline output
alp status                                    # Check local daemon status
```

## Context and targets

Every daemon-connected command resolves a target daemon, a workspace when needed, and any resource identifiers you pass on the command line.

### Selecting a daemon

Pass the [global options](/docs/reference/cli#global-options) `--home <path>` or `--host <target>` before or after the command name to choose which daemon runs the command. When you omit both flags, the CLI checks `ALP_HOME` and `ALP_HOST`, then falls back to `~/.alp`.

| Selectors                                 | Daemon targeted                                         |
| ----------------------------------------- | ------------------------------------------------------- |
| `--home <path>`                           | Local daemon home, overriding `ALP_HOME` and `ALP_HOST` |
| `--host <target>`                         | Explicit endpoint, overriding `ALP_HOME` and `ALP_HOST` |
| Both flags or conflicting duplicate flags | Fails with `TARGET_AMBIGUOUS`                           |
| Only `ALP_HOME` or only `ALP_HOST`        | The configured local home or endpoint                   |
| Both `ALP_HOME` and `ALP_HOST`, no flag   | Fails with `TARGET_AMBIGUOUS`                           |
| Neither flag nor environment variable     | Default local home, `~/.alp`                            |

Local-only commands (`onboard`, `start`, `daemon run`, `daemon config`, and `daemon set-password`) reject `--host` and ignore `ALP_HOST`.

The `--host` option and `ALP_HOST` accept any standard Alp daemon endpoint:

| Endpoint format             | Example                                  |
| --------------------------- | ---------------------------------------- |
| `host:port`                 | `devbox:6868` or `100.64.0.12:6868`      |
| `ws://` or `wss://`         | `wss://alp.example.com/ws`               |
| Unix socket or Windows pipe | `/run/alp/daemon.sock` or `\\.\pipe\alp` |
| `ssh://`                    | `ssh://deploy@build-box?daemonPort=6868` |
| Relay pairing offer URL     | `https://app.paseo.sh/#offer=...`        |

Relay pairing connections allow up to 90 seconds for the initial handshake. If the target daemon requires authentication under its [access and permissions](/docs/server/access-and-permissions) configuration, set `ALP_PASSWORD` in your environment or add `?password=...` to an `ssh://` URI. Local commands targeting `--home` connect over the user-private owner IPC socket and do not require `ALP_PASSWORD`.

### Workspace placement

When you run `alp run`, the CLI picks the target workspace in this order:

1. `--new-workspace local|worktree` creates a separate local or worktree-backed workspace for the run, overriding `ALP_AGENT_ID` and `ALP_WORKSPACE_ID` (cannot be combined with `--workspace`).
2. `--workspace <id>` selects an existing workspace explicitly.
3. `ALP_AGENT_ID`, validated against the target daemon: when an agent running inside Alp invokes `alp run` against its own daemon without `--new-workspace` or `--workspace`, the new agent starts as its subagent in the caller's workspace. Passing `--workspace <id>` or `--new-workspace` places that subagent in the requested workspace while keeping its parent link. If the command targets a different daemon via `--host` or `--home`, `ALP_AGENT_ID` does not match on that daemon and is ignored.
4. `ALP_WORKSPACE_ID`, set inside workspace terminals and agent sessions to the current workspace ID.
5. Otherwise, `alp run` creates a new local workspace for `--cwd` (or the current directory).

Workspace-scoped commands such as `alp script` and `alp terminal` accept `--workspace <id>` to disambiguate directories that hold multiple workspaces. `alp workspace setup`, `rename`, and `archive` take the workspace ID as a positional argument.

### Resolving IDs

Identifier matching depends on the resource type:

- **Agents**: match a full UUID, an unambiguous case-insensitive ID prefix, or an exact or partial agent title. Ambiguous prefixes or titles fail without making changes.
- **Terminals**: match an exact terminal ID, an unambiguous case-insensitive ID prefix, or an exact or partial terminal name.
- **Connected hosts (`alp host`)**: require the exact `registrationId` (such as `hst_...`), never the host label.
- **Workspaces, projects, schedules, and usage reports**: require the exact ID returned by their `ls` or `create` commands.

Titles and labels can change or collide, so scripts should capture and pass full IDs.

## Machine-readable output and scripting

Most commands print human-readable tables by default. Use the global output flags to produce stable data for shell scripts and pipelines:

| Flag                               | Behavior                                  |
| ---------------------------------- | ----------------------------------------- |
| `-o, --format <table\|json\|yaml>` | Select output format (`table` by default) |
| `--json`                           | Alias for `--format json`                 |
| `-q, --quiet`                      | Print minimal output (resource IDs only)  |
| `--no-headers`                     | Omit header rows from table output        |
| `--no-color`                       | Disable ANSI color codes                  |

To enforce structured output from an agent run, pass `--output-schema` to `alp run` with either a JSON Schema file path or an inline JSON Schema object. The command prints only the validated JSON payload to stdout and cannot be combined with `--no-wait`.

Capture an agent ID, wait for completion, verify that it reached `idle`, and inspect the result:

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

Stream live timeline entries as newline-delimited JSON (NDJSON):

```bash
alp attach "$agent_id" --json | jq -r '.type'
alp logs "$agent_id" -f --json | jq -c 'select(.type == "tool_call")'
```

In streaming JSON mode, status notices go to stderr so stdout stays valid NDJSON.

Validate a structured verdict in a loop:

```bash
verdict=$(alp run --provider claude \
  --output-schema '{"type":"object","properties":{"passed":{"type":"boolean"},"summary":{"type":"string"}},"required":["passed","summary"],"additionalProperties":false}' \
  "verify that all unit tests pass and summarize any remaining failures")

echo "$verdict" | jq -e '.passed == true' >/dev/null
```

## Exit codes

| Code                 | Meaning                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`                  | Command succeeded. `alp usage` also exits `0` when individual usage reports are unavailable or failed.                                                                                    |
| `1`                  | Command failed because of invalid arguments, an ambiguous or missing target, an unreachable daemon, or a blocked action such as `PROJECT_REMOVE_BLOCKED` or a non-forced archive warning. |
| Supervisor exit code | `alp daemon run` stays attached in the foreground and exits with the supervisor process's exit code.                                                                                      |

Errors are written to stderr. Commands that use the structured error renderer format errors as JSON when `--json` is set, while commands such as `alp attach` write plain-text errors. Commands handle closed stdout pipes (`EPIPE`, such as `alp ls | head -n 1`) cleanly without raising an uncaught error.

## Common workflows

### Run an agent and wait for completion

Use [`alp run`](/docs/reference/cli#alp-run) to start an agent with a chosen provider and model, [`alp wait`](/docs/reference/cli#alp-wait) with `--json` to verify the agent reached `idle` (rather than `permission`, `timeout`, or `error`), and `alp logs` to inspect its final output:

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

### Launch work in an isolated worktree

Use [`alp workspace`](/docs/reference/cli#alp-workspace) to create a worktree-backed workspace from `origin/main` so an agent edits files without touching your active branch, then launch it inside that workspace with [`alp run`](/docs/reference/cli#alp-run):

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

### Target a remote host over SSH

Target a remote [`alp daemon`](/docs/reference/cli#alp-daemon) directly over SSH, or register it as a persistent connected host on your local daemon with [`alp host`](/docs/reference/cli#alp-host):

```bash
alp --host ssh://deploy@build-box ls
alp host add ssh://deploy@build-box --label build-box --meta role=ci
alp host ls --json
```

### Schedule a recurring task

Use [`alp schedule`](/docs/reference/cli#alp-schedule) to launch a fresh agent every 30 minutes:

```bash
alp schedule create --every 30m --provider codex --cwd ~/dev/my-app "Check CI status and summarize failures"
```
