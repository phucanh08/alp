# UtraCode

UtraCode runs a Main → Worker hierarchy of agents (Codex and Claude) inside the daemon. It is native: it does not depend on the plugin runtime, so it works with `pluginsEnabled: false`. It came from the standalone UtraCode plugin; the role and workflow texts are Vietnamese on purpose.

Code lives in `packages/server/src/server/utracode/`. The tools are registered in the agent tool catalog (`agent/tools/alp-tools.ts`), group `orchestration`, scope `agent`.

## What is native today

| Piece                                                                | State                                                          |
| -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `create_worker`, `read_workflow`, `read_agent_reference`             | Native tools                                                   |
| Repo layer (`.utracode/`), host layer, bundled layer                 | Native                                                         |
| Completion, error and permission notices to Main                     | Native `notifyOnFinish` of `create_agent`; no UtraCode watcher |
| Script workflows (`run_workflow`), resume, `read_workflow_result`    | Not ported                                                     |
| `create_workflow_maker`, model fallback, `disabledProviders`, `fork` | Not ported                                                     |
| Claude `disallowedTools` enforcement of an agent's `tools`           | Not ported; the allowlist is prompt text only                  |
| Settings UI and slash commands                                       | Not ported                                                     |

## Opt-in

UtraCode does nothing for an agent that did not choose it. An agent takes part when either holds:

- **Session:** the agent has the label `paseo.utracode=main`. Agents cannot write `paseo.*` labels, so only the user (for example `alp run --label`) or the daemon can set it.
- **Workspace:** the workspace metadata has `utracode: true` (`update_workspace` with `metadata: { utracode: true }`).

The opt-in selects who uses UtraCode; it is not a security boundary. An agent can set workspace metadata itself, and the permission ceiling below is what bounds what it can create.

The tools are registered for every agent, and each call checks the opt-in and returns an error when it is off. The check runs per call because the catalog is built synchronously and workspace records load asynchronously.

Workers carry `paseo.utracode.depth` (1 to 3) and optionally `paseo.utracode.no-sub-workers`; those labels drive who may call `create_worker`. Tier 3, and any Worker created with `allowSubWorkers: false`, cannot.

## Layers

`.utracode/` in the agent's working directory, then the host directory, then the bundled assets. The first layer that has the item wins, and a malformed item in a higher layer is an error, not a fallback.

- The host directory is `$ALP_HOME/utracode/`. While it does not exist, `$ALP_HOME/plugin-data/utracode/` (the old plugin's data) is used, so existing overrides keep working. Both use the same layout: `workflows/<id>.md`, `agents/<id>/AGENT.md`, `agents/<id>/references/`.
- A repo agent cannot use `mode: bypass`: a checkout cannot grant itself unattended permissions.
- `utracode:<id>` skips the repo layer; a bare id checks it first.
- Files are read without following symlinks, capped at 128 KiB.

Bundled assets are the Markdown under `src/server/utracode/assets/`. Edit them, then run `npm run sync:utracode` in `packages/server`; `bundled.gen.ts` is generated and a test fails when it is stale.

## Permissions

`create_worker` goes through the same `assertWithinCeiling` as `create_agent`, so a Worker cannot be more permissive than its creator. A Main in `default` mode cannot create a Worker whose agent mode maps to `auto` (Claude) or `auto-review` (Codex). Start Main in a mode at least as permissive as the Workers you want.

## Version drift

The daemon reports `server_info.features.utracode`. A client that surfaces UtraCode must check it and tell the user to update the host when it is absent; it never falls back. No client surface exists yet.

## The old plugin

If the UtraCode plugin is still installed, its agent tools named `create_worker`, `read_workflow` or `read_agent_reference` are skipped in favour of the native ones (`UTRACODE_NATIVE_TOOL_NAMES`), and its hooks still run. Remove the plugin when you switch, so only one implementation shapes prompts and tiers.
