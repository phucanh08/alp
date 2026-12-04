---
title: Related projects
description: Projects related to Alp and built by the community.
nav: Related projects
order: 7
category: Getting started
---

# Related projects

These projects are related to Alp and built by the community.

## Plugins

Browse the [plugin registry](/plugins) for reviewed community plugins. To share your own, follow
[Publish a plugin](/docs/plugins/publishing) for package preparation and submission.
Plugins run unsandboxed; read their listing and source before installing.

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
