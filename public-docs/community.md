---
title: Related projects
description: Community-built plugins, integrations, and hosting setups for Alp.
nav: Related projects
order: 91
category: Community
---

# Related projects

Community-built plugins, editor integrations, and hosting setups that extend Alp.

## Plugins

Browse reviewed community plugins in the [plugin registry](/plugins). To build and publish your own, see [Plugins](/docs/plugins).

Plugins run unsandboxed with full local access. Review a plugin's listing and source code before installing it.

## Tools and integrations

| Project                                                                                  | What it does                                                                                                                         |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| [Alp for VS Code](https://marketplace.visualstudio.com/items?itemName=hinnes.alp-vscode) | Opens the matching Alp project or worktree in VS Code and adds agent chat, file mentions, and editor links.                          |
| [VS Code Web plugin](https://github.com/itsjustanks/alp-plugin-vscode-web)               | Opens a live Alp worktree in `vscode.dev` through a VS Code tunnel, including workspaces on headless hosts.                          |
| [Alp Icon](https://github.com/gpambrozio/alp-menubar)                                    | Shows workspace status across Alp hosts in the macOS menu bar and opens a workspace with one click.                                  |
| [Alp Cross-Daemon Comms](https://github.com/xpufx/alp-cross-daemon-comms)                | Lets agents communicate with agents on another Alp daemon through an MCP server.                                                     |
| [Alp Antigravity ACP](https://github.com/tiezbro/alp-agy-acp)                            | Connects Google Antigravity CLI to Alp through ACP, with Alp-specific context, permissions, and concurrency handling.                |
| [Desvio](https://github.com/cleiter/desvio)                                              | Rebuilds a personal fork from a set of branches, using an agent to resolve new conflicts and Git rerere to replay known resolutions. |

## Hosting and infrastructure

| Project                                                                 | What it does                                                                                                                                                         |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Alp Self-hosted](https://github.com/blockfeed/alp-selfhosted)          | Packages the Alp web UI and a local daemon as a Docker deployment.                                                                                                   |
| [Devbox Fleet](https://github.com/omrihaviv/devbox-fleet)               | Provisions and maintains per-developer GCP devboxes with Alp, coding agents, and Tailscale access.                                                                   |
| [Alp Vercel Sandbox](https://github.com/vercel-labs/alp-vercel-sandbox) | Creates persistent Vercel Sandboxes running a Alp daemon with Codex, Claude Code, OpenCode, or Pi through Vercel AI Gateway. Pair each sandbox as a remote Alp host. |
