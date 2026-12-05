# UtraCode

UtraCode runs a Main → Worker hierarchy of agents (Codex and Claude) inside the daemon. It is native: it does not depend on the plugin runtime, so it works with `pluginsEnabled: false`. It came from the standalone UtraCode plugin; the role and workflow texts are Vietnamese on purpose.

Code lives in `packages/server/src/server/utracode/`. The tools are registered in the agent tool catalog (`agent/tools/alp-tools.ts`), group `orchestration`, scope `agent`.

## What is native today

| Piece                                                                                           | State                                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `create_worker`, `read_workflow`, `read_agent_reference`                                        | Native tools                                                                                      |
| `run_workflow`, `read_workflow_result`, `resumeFromRunId`, the seven bundled scripts            | Native; see [Workflow scripts](#workflow-scripts)                                                 |
| Repo layer (`.utracode/`), host layer, bundled layer                                            | Native                                                                                            |
| Completion, error and permission notices to Main                                                | Native `notifyOnFinish` of `create_agent` for Workers; the runner's own message for workflow runs |
| `create_workflow_maker`, `fork`, model validation and default-model fallback in `create_worker` | Native                                                                                            |
| Claude `disallowedTools` enforcement of an agent's `tools`                                      | Native for Claude (`roleProviderOptions`); Codex has no switch and gets the prompt note only      |
| Host settings page (opt-in, providers, library, runs and resume)                                | Native; see [App](#app)                                                                           |
| Slash commands `/docs-init`, `/docs-update`, `/docs-migrate`                                    | Native; see [Slash commands](#slash-commands)                                                     |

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

## Workflow scripts

`run_workflow` runs a `.workflow.js` script in a Node child process started with `--permission` and a 64 MB heap, so the script has no filesystem, network or child-process access; it reaches the daemon only through `agent()`, `parallel()`, `pipeline()` and the other host calls, over IPC. The sandbox, runner and the bundled scripts are the plugin's, unchanged except where the host differs.

- **Who can run one:** Main and tier 1 Workers. The agents a workflow starts are tier 3 and carry `paseo.utracode.run=<runId>`.
- **Where it runs:** the daemon (`utracode/workflow/`). `daemon-host.ts` is the only file that touches the agent manager; the runner talks to the `WorkflowHost` interface, which tests replace with a scripted host.
- **Runs:** `<host root>/runs/<runId>/{run.json,steps.jsonl,result.json}` (host root as in [Layers](#layers)). A run left `running` by a stopped daemon is marked `interrupted` on first use. Old runs are pruned past 7 days, 50 runs or 200 MiB.
- **Resume:** `resumeFromRunId` reruns the current script and reuses a step only when its prompt, options and the agent definition match. Only the run's creator or one of their ancestors can resume it, in the same workspace; a live run is aborted and archived before the new one starts. The cache key hashes the agent definition, so runs made by the old plugin do not resume natively.
- **Differences from the plugin:** no provider quota check when picking a fallback model (the daemon exposes no quota data to this module; the 429 retry still switches model once); `outputSchema` is not passed to Codex, so schema answers rely on the prompt and the two correction rounds; `disabledProviders` is read from `<host root>/settings.json`, with no UI to edit it.

## Permissions

`create_worker` and every workflow agent go through the same `assertWithinCeiling` as `create_agent`, so a Worker cannot be more permissive than its creator. A Main in `default` mode cannot create a Worker whose agent mode maps to `auto` (Claude) or `auto-review` (Codex). Start Main in a mode at least as permissive as the Workers you want.

## Version drift

The daemon reports `server_info.features.utracode`. A client that surfaces UtraCode must check it and tell the user to update the host when it is absent; it never falls back. The host settings page does exactly that.

## Slash commands

The three bundled commands (`assets/commands/*.md`, generated into `bundled.gen.ts`) are daemon-side. `list_commands_response` adds them for an agent that is a Main (session label or workspace opt-in) and for a draft whose `cwd` matches an opted-in workspace, so the composer shows them like any provider command. When a user message is exactly `/name [args]`, `handleSendAgentMessageRequest` sends the rendered template instead (`$ARGUMENTS`, or the command default when empty). Agent-to-agent messages, Workers and agents that did not opt in are never expanded. The text the user typed is replaced, not echoed, so the timeline shows the expanded prompt.

## App

`packages/app/src/utracode/` renders one section on the host settings page, gated by `useHostFeature(serverId, "utracode")`.

- **Opt-in** is a switch per workspace that patches `workspace.metadata.utracode` through `workspace.metadata.update`. It is the only opt-in the UI writes.
- **Providers** write `disabledProviders` to the host `settings.json` (`utracode.library.apply_change`, op `set_disabled_providers`).
- **Library** lists agents, workflows and scripts with their layer. Editing a repo or bundled entry saves a host copy that overrides it; deleting a host copy restores the bundled one. The repo layer is never written.
- **Runs** poll `utracode.runs.list` every 4 seconds for the chosen workspace. A run that ended asking for a decision shows its questions and an answer box; resume sends the answer as `decisions`. Run rows link to the caller and the last Worker.

The strings live in a separate `utracode` i18n namespace and ship in English only: `i18n/resources.test.ts` holds each locale to parity and a translated-string threshold, so the copy is translated in one pass later.

## Session prompts

`AgentManager` takes a `launchPrompts` callback (`utracode/launch-prompts.ts`) that runs on every interactive session open, so no plugin hook is involved. An opted-in Main gets `MAIN_INSTRUCTIONS`; every UtraCode tier gets the disabled-provider notice built from `settings.json`. Workers keep their tier text in the system prompt `create_worker` built.

## The old plugin

If the UtraCode plugin is still installed, its agent tools named `create_worker`, `read_workflow` or `read_agent_reference` are skipped in favour of the native ones (`UTRACODE_NATIVE_TOOL_NAMES`). Its `agent.open.before` hook also appends Main, Worker-tier and provider-notice prompts. For a UtraCode session the daemon drops plugin prompts that start with the prefixes in `SUPERSEDED_PLUGIN_PROMPT_PREFIXES` and uses its own, so nothing repeats. Its other hooks still run. Remove the plugin when you switch.

The plugin's data stays usable. `<home>/plugin-data/utracode` is the host root (overrides, `settings.json`, `runs/`) until `<home>/utracode` has its own `agents/`, `workflows/` or `settings.json`; a native directory that only holds `runs/` does not move the root. Old runs are listed in the UI. They have no stored request, so they cannot be resumed from the UI, and a native `resumeFromRunId` re-runs their steps because the cache keys differ.
