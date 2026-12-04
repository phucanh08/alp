---
title: Getting started
description: Install Alp and start running coding agents from anywhere.
nav: Getting started
order: 1
category: Getting started
---

# Getting started

Alp is an agentic development environment for running coding agents, editing files, reviewing changes, and testing your work. Agents run on your machines; desktop, mobile, web, and CLI clients let you work from anywhere. Choose how to install it below.

## Desktop app (recommended)

Build the Alp desktop app from this checkout with `npm ci` and `npm run build:desktop`. The upstream Paseo builds are available at [paseo.sh/download](https://paseo.sh/download) · [GitHub releases page](https://github.com/getpaseo/paseo/releases)

The desktop app bundles its own daemon and starts it automatically, no separate install required. On first launch you'll see a brief startup screen, then connect from your phone using **Settings → your host → Pair Device**.

## Server / CLI

From the repository root, build the CLI and start the daemon.

```bash
npm ci
npm run build:server
node packages/cli/bin/alp
```

Alp starts the daemon locally, then asks whether to enable the end-to-end encrypted relay and print a pairing QR code. If you decline, enter the daemon address manually over TCP, Tailscale, or another VPN.

The daemon can also serve the browser web app itself, so you can use the full UI without the hosted app. See [Self-hosting the web UI](/docs/web-ui).

Configuration and local state live under `ALP_HOME` (defaults to `~/.alp`).

## Docker

For servers, dev boxes, NAS devices, or homelab hosts, build and run the image from this checkout.

```bash
docker build -f docker/base/Dockerfile -t alp:local .
docker run -d --name alp \
  -p 6868:6868 \
  -e ALP_PASSWORD=change-me \
  -v "$PWD/alp-home:/home/alp" \
  -v "$PWD:/workspace" \
  alp:local
```

Then open `http://localhost:6868`.

The image runs the daemon and serves the bundled web UI. It does not bundle agent CLIs, so extend it with the agents you use. See [Docker](/docs/docker) for Compose, reverse proxy, agent install, and security examples.

## Where next

- [Run parallel tasks](/docs/parallel-development), use separate worktrees, review diffs, and test changes in the desktop app.
- [Connectivity](/docs/connectivity), connect through the relay or Tailscale.
- [Docker](/docs/docker), run the daemon and bundled web UI in a container.
- [Workspaces](/docs/workspaces), the project, workspace, and session model Alp is built around.
- [Providers](/docs/providers), what a provider is and how Alp wraps existing CLIs.
- [Orchestration](/docs/orchestration), let one agent delegate work to other providers and models.
- [Plugins](/docs/plugins), add trusted local surfaces, sidebar actions, daemon behavior, and composer attachments.
- [CLI reference](/docs/cli), every command.
- [Self-hosting the web UI](/docs/web-ui), serve the browser app from your own daemon.
- [GitHub repo](https://github.com/getpaseo/paseo)
- [Report an issue](https://github.com/getpaseo/paseo/issues)

## Prerequisites

Alp manages other agents, it doesn't ship one. Before it's useful, install at least one provider CLI yourself and make sure it works with your credentials. See [Supported providers](/docs/supported-providers) for the full list.

You'll also want the [GitHub CLI](https://cli.github.com/) (`gh`) installed and authenticated, Alp uses it for PR-aware worktrees and a few orchestration features.
