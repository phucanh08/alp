---
title: Running the daemon
description: Start, stop, reload, and supervise the Alp daemon on a workstation or server.
nav: Running the daemon
order: 60
category: Server
---

# Running the daemon

The Alp daemon runs on the machine where your repositories and coding agents live. Clients connect to it from Alp Desktop, the mobile app, the browser UI, or the CLI.

On a personal computer, start the daemon in managed background mode so `config.json` controls its settings. On a server, VM, or container managed by systemd or [Docker](/docs/server/docker), run it in the foreground so the supervisor owns the process lifecycle and environment variables.

## Background mode and foreground mode

Alp provides two launch commands that differ in process ownership and how environment variables apply.

| Mode       | Command                      | Process model                  | Daemon `ALP_*` env overrides               |
| ---------- | ---------------------------- | ------------------------------ | ------------------------------------------ |
| Background | `alp daemon start` (`start`) | Managed background supervisor  | Stripped so `config.json` is authoritative |
| Foreground | `alp daemon run`             | Attached to calling supervisor | Applied as deployment overrides            |

### Managed background mode

Use `alp daemon start` (or the shorthand `alp start`) on workstations and long-lived hosts where Alp manages its own background process:

```bash
alp daemon start
```

Background mode strips inherited `ALP_*` daemon setting overrides from the launch environment so `config.json` stays the single source of truth. Update [daemon configuration](/docs/configuration) with `alp daemon config set` or by editing `$ALP_HOME/config.json`.

### Foreground deployment mode

Use `alp daemon run` when systemd, Docker, or another process supervisor owns the daemon:

```bash
ALP_LISTEN=0.0.0.0:6868 \
ALP_PASSWORD=change-me \
ALP_WEB_UI_ENABLED=true \
alp daemon run
```

Foreground mode keeps deployment environment variables active for the supervisor lifetime, including `ALP_LISTEN`, `PORT`, `ALP_PASSWORD`, `ALP_RELAY_ENABLED`, `ALP_WEB_UI_ENABLED`, `ALP_HOSTNAMES`, and `ALP_TRUSTED_PROXIES`. Worker restarts retain those launch overrides. To change an override, update the supervisor environment and restart the service.

## Managing the daemon lifecycle

Use the [`alp daemon`](/docs/reference/cli#alp-daemon) commands to inspect, stop, restart, and reload a daemon.

### Check status

Inspect the running daemon, its PID, listen address, and provider status:

```bash
alp daemon status
```

To inspect a remote daemon over SSH or TCP, pass `--host` before the subcommand:

```bash
alp --host ssh://user@server daemon status
```

### Stop the daemon

Stop the running daemon gracefully:

```bash
alp daemon stop
```

Available flags:

- `--keep-terminals`: Leave workspace terminals running so the next daemon started for the same home reattaches to them.
- `--force`: Force-kill a local daemon process if graceful shutdown fails. Requires a local home and cannot be combined with `--keep-terminals`.
- `--timeout <seconds>`: Graceful exit deadline (default: `15`).

### Restart the daemon

Restart the daemon worker while retaining its supervisor process and launch environment:

```bash
alp daemon restart
```

Running terminals survive a restart by default. Pass `--kill-terminals` to close every terminal during the restart:

```bash
alp daemon restart --kill-terminals
```

### Reload configuration without restarting

Apply changes from `config.json` without restarting the daemon or dropping agent sessions:

```bash
alp daemon reload
```

The daemon applies live changes for runtime-safe settings such as `daemon.auth.password`, `daemon.tools`, and `agents.metadataGeneration`. Active connections stay open for most live changes; setting or replacing `daemon.auth.password` disconnects other remote sessions, while removing the password leaves existing sessions connected. The configuration reference lists all [reloadable vs restart-required settings](/docs/reference/configuration#reloadable-settings).

If a changed key requires a restart (such as `daemon.listen`) or is locked by a launch environment override from `alp daemon run`, the command reports the affected paths and prints the restart command.

## Running under systemd

On Linux servers, run Alp under systemd with `alp daemon run` so systemd handles restarts and logging:

```ini
[Unit]
Description=Alp Daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=dev
WorkingDirectory=/home/dev
Environment=ALP_HOME=/home/dev/.alp
Environment=ALP_LISTEN=127.0.0.1:6868
ExecStart=/usr/local/bin/alp daemon run
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now alp
```

Keep `ALP_LISTEN` on `127.0.0.1:6868` unless you need direct network access. If you bind beyond localhost, protect the daemon with a [daemon password](/docs/server/access-and-permissions#daemon-password) or device-based [access & permissions](/docs/server/access-and-permissions), and configure [remote access](/docs/server/remote-access) over SSH, Tailscale, or the Alp relay.

## State directory and logs

By default, the daemon stores all state in `~/.alp`. Override this directory with `ALP_HOME` or `--home <path>` to run separate isolated daemons on the same machine.

| Path                  | Purpose                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `config.json`         | Persistent daemon configuration                                              |
| `alp.db`              | SQLite database for workspaces, agent state, access accounts, and MCP tokens |
| `daemon.log`          | Daemon runtime log file                                                      |
| `daemon-keypair.json` | Persistent X25519 keypair for relay encryption (mode `0600`)                 |
| `hosts.json`          | Saved connected host registrations and credentials (mode `0600`)             |
| `worktrees/`          | Alp-managed git worktrees                                                    |

Treat `$ALP_HOME` as sensitive local state and keep private key and credential files out of backups and support bundles.

There is no `alp daemon logs` command. Read `$ALP_HOME/daemon.log` directly:

```bash
tail -f ~/.alp/daemon.log
```
