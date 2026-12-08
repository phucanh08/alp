# UtraCode

UtraCode runs a Main → Worker hierarchy of agents (Codex and Claude) inside the daemon. It is native: it does not depend on the plugin runtime, so it works with `pluginsEnabled: false`. It came from the standalone UtraCode plugin; the role and workflow texts are Vietnamese on purpose.

Code lives in `packages/server/src/server/utracode/`. The tools are registered in the agent tool catalog (`agent/tools/alp-tools.ts`), group `orchestration`, scope `agent`.

## What is native today

| Piece                                                                                           | State                                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `create_worker`, `read_workflow`, `read_agent_reference`                                        | Native tools                                                                                      |
| `run_workflow`, `read_workflow_result`, `resumeFromRunId`, the seven bundled scripts            | Native; see [Workflow scripts](#workflow-scripts)                                                 |
| Project layer (`.alp/`), host layer, bundled layer                                              | Native                                                                                            |
| Completion, error and permission notices to Main                                                | Native `notifyOnFinish` of `create_agent` for Workers; the runner's own message for workflow runs |
| `create_workflow_maker`, `fork`, model validation and default-model fallback in `create_worker` | Native                                                                                            |
| Claude `disallowedTools` enforcement of an agent's `tools`                                      | Native for Claude (`roleProviderOptions`); Codex has no switch and gets the prompt note only      |
| Host settings page (opt-in, providers, library, runs and resume)                                | Native; see [App](#app)                                                                           |
| Slash commands `/docs-init`, `/docs-update`, `/docs-migrate`                                    | Native; see [Slash commands](#slash-commands)                                                     |

## Opt-in

UtraCode is ON by default. A workspace opts out, not in. An agent takes part when one of these holds, checked in this order (`resolveTier`):

- **Session:** the agent has the label `paseo.utracode=main`. Agents cannot write `paseo.*` labels, so only the user (for example `alp run --label`) or the daemon can set it. It outranks a workspace that is off.
- **Workspace:** the workspace metadata has `utracode: true` (on) or `utracode: false` (off). Explicit flags written before the default existed keep their meaning.
- **Host default:** `enabledByDefault` in the host `settings.json` (see [Layers](#layers)), ON when absent. A workspace with no `utracode` key, old or new, follows it. Removing the key (`utracode: null` in `update_workspace`) returns the workspace to inheriting.

Workers keep their depth label and are never affected by the default.

The opt-in selects who uses UtraCode; it is not a security boundary. An agent can set workspace metadata itself, and the permission ceiling below is what bounds what it can create.

The tools are registered for every agent, and each call checks the opt-in and returns an error when it is off. The check runs per call because the catalog is built synchronously and workspace records load asynchronously.

Workers carry `paseo.utracode.depth` (1 to 3) and optionally `paseo.utracode.no-sub-workers`; those labels drive who may call `create_worker`. Tier 3, and any Worker created with `allowSubWorkers: false`, cannot.

## Main mode

A Main works in one of two modes, switched with the **UtraCode** button on its composer:

- **Flexible** (off): small work (one file, one command, a short diff review) the Main does itself or hands to one Worker without a workflow.
- **Workflow first** (on): every repo task goes through a workflow, small ones too. `run_workflow` for a matching script, `create_worker` with a guide workflow, `create_workflow_maker` when unsure, and a Worker without a workflow only when nothing fits, said so in the report. The Main edits no files and answers only questions and short exchanges; UI/UX work that needs constant feedback stays with the user.

The rules of each mode live only in `MAIN_MODE_RULES` (`prompts.ts`). `MAIN_INSTRUCTIONS`, which the `create_worker` description also carries, states neither, so it fits both.

Who gets the button: a Main in a workspace where UtraCode is on (`resolveTier` gives `main`), the composer of a draft in such a workspace too. Workers, the Bot (it keeps the flexible text) and agents where UtraCode is off get none (`createUtracodeMainModeResolver`).

The value belongs to the daemon:

- The control is the toggle `utracode_workflow_first`. `AgentManager` adds it to the agent's controls and options on the wire only (`agent-projections.ts`); it is never stored with the provider's controls, never passed to `applyOptions` or `createSession`, so no provider validates or rejects it.
- The user's choice is stored as the label `paseo.utracode.mode` (`flexible` or `workflow-first`). Labels persist with the record, and agents cannot write `paseo.*`; `create_agent` and `update_agent` also refuse the key in `features`. A draft's value becomes the label at create, and so does a value sent with a provider switch. The app neither saves it nor reads it back as a provider's last-used option (`isAgentOwnedOption`), so one Main's choice does not override the defaults for every new Main. A draft shows the value the user picked last; before any pick it shows the workspace or host default.
- Without the label the mode comes from workspace metadata `utracodeMainMode`, then the host `settings.json` `mainMode`, then `flexible`. It is resolved when a session opens, so a changed default reaches a Main the next time it opens.

The system prompt is fixed when a session opens, so a change must reach the running session another way. Providers have no shared per-turn hidden context, so after the button moves the next user message gets a note ahead of its text (`mainModeChangeNote`) naming the new mode and its rules (`session.ts`, `takeUtracodeModeNote`). Agent-to-agent messages never take it, and toggling back before the next message sends none. The note is left out of the request a retried `messageId` is compared against. A session that opens over existing history gets the mode in its launch prompt, and its next user message restates it anyway: an older note in that history may name the other mode, and the Main follows the latest note.

## Layers

The project layer, then the host directory, then the bundled assets. The first layer that has the item wins, and a malformed item in a higher layer is an error, not a fallback.

- The project layer is `.alp/` at the project's root checkout, next to [project memory](project-memory.md): `.alp/agents/<id>/AGENT.md`, `.alp/agents/<id>/references/`, `.alp/workflows/<id>.md`, `.alp/workflows/<id>.workflow.js`, `.alp/commands/<name>.md` ([Slash commands](#slash-commands)) and `.alp/skills/<name>/` ([Skills](#skills)). A worktree resolves to its project's `rootPath` (`resolveProjectRoot` in `bootstrap.ts`), so every workspace of a project uses one copy. A `cwd` outside any workspace uses its own `.alp/`.
- Commit these files; only `.alp/memory/` is git-ignored. A workflow from the project layer is inlined into the Worker's handoff, because a Worker in a worktree may hold a different copy of the file or none.
- Agents save to the project layer with `write_project_workflow` and `write_project_agent`, which write as the daemon for the same reason memory writes do: an agent in a worktree writing to the root checkout hits Codex's sandbox and Claude's outside-the-folder prompts. The WorkFlow Maker saves new workflows this way.
- `.utracode/` in the agent's working directory, the old project layer, is still read after `.alp/` (`COMPAT(utracode-repo-dir)`). It goes away with the next stable release; move its contents to `.alp/` at the project root.
- The wire and the code call the project layer `repo` (`UtracodeSourceSchema`); the app labels it Project.
- The host directory is `$ALP_HOME/utracode/`. While it does not exist, `$ALP_HOME/plugin-data/utracode/` (the old plugin's data) is used, so existing overrides keep working. Both use the same layout: `workflows/<id>.md`, `agents/<id>/AGENT.md`, `agents/<id>/references/`, `commands/<name>.md`, `skills/<name>/`.
- A project agent cannot use `mode: bypass`: a checkout cannot grant itself unattended permissions. `write_project_agent` refuses it too.
- `utracode:<id>` skips the project layer; a bare id checks it first.
- Files are read without following symlinks, `.alp` itself included, capped at 128 KiB.

Bundled assets are the Markdown under `src/server/utracode/assets/`. Edit them, then run `npm run sync:utracode` in `packages/server`; `bundled.gen.ts` is generated and a test fails when it is stale.

## Workflow scripts

`run_workflow` runs a `.workflow.js` script in a Node child process started with `--permission` and a 64 MB heap, so the script has no filesystem, network or child-process access; it reaches the daemon only through `agent()`, `parallel()`, `pipeline()` and the other host calls, over IPC. The sandbox, runner and the bundled scripts are the plugin's, unchanged except where the host differs.

- **Who can run one:** Main and tier 1 Workers. The agents a workflow starts are tier 3 and carry `paseo.utracode.run=<runId>`.
- **Where it runs:** the daemon (`utracode/workflow/`). `daemon-host.ts` is the only file that touches the agent manager; the runner talks to the `WorkflowHost` interface, which tests replace with a scripted host.
- **Runs:** `<host root>/runs/<runId>/{run.json,steps.jsonl,result.json}` (host root as in [Layers](#layers)). A run left `running` by a stopped daemon is marked `interrupted` on first use. Old runs are pruned past 7 days, 50 runs or 200 MiB.
- **Resume:** `resumeFromRunId` reruns the current script and reuses a step only when its prompt, options and the agent definition match. Only the run's creator or one of their ancestors can resume it, in the same workspace; a live run is aborted and archived before the new one starts. The cache key hashes the agent definition, so runs made by the old plugin do not resume natively.
- **Differences from the plugin:** no provider quota check when picking a fallback model (the daemon exposes no quota data to this module; the 429 retry still switches model once); `outputSchema` is not passed to Codex, so schema answers rely on the prompt and the two correction rounds; `disabledProviders` is read from `<host root>/settings.json`.

## Permissions

`create_worker` and every workflow agent go through the same `assertWithinCeiling` as `create_agent`, so a Worker cannot be more permissive than its creator. A Main in `default` mode cannot create a Worker whose agent mode maps to `auto` (Claude) or `auto-review` (Codex). Start Main in a mode at least as permissive as the Workers you want.

The Bot ([bot.md](bot.md#delegation)) is an agent that gets the Main instructions by default. It creates project workers with `create_workspace` and `create_agent` rather than `create_worker`, which only places a Worker in the caller's own workspace.

## Version drift

The daemon reports `server_info.features.utracode`. A client that surfaces UtraCode must check it and tell the user to update the host when it is absent; it never falls back. The host settings page does exactly that.

## Slash commands

A slash command is a prompt template only the user fires: agents never see the list and have no tool to call one. Commands come in the same layers as agents and workflows: `.alp/commands/<name>.md` at the project root, then `<host root>/commands/`, then the bundled `/docs-init`, `/docs-update` and `/docs-migrate` (`assets/commands/*.md`). The first layer with a name wins. A command file has optional `description`, `argumentHint` and `argumentDefault` metadata and a body with `$ARGUMENTS`; Claude-style `.claude/commands/*.md` files copy over unchanged.

- **Who gets them:** every agent where UtraCode is on, Main and Workers alike, and a draft whose `cwd` matches such a workspace (a `cwd` with no workspace follows the host default). Since the user chooses to fire one, a Worker gets `/docs-*` too; the template tells a Worker that cannot delegate to run the workflow itself.
- **Listing:** `list_commands_response` merges them with the provider's commands. A daemon command replaces a provider command or skill of the same name, because the daemon expands it before the provider sees the message. They are listed even when the provider's own listing fails; the response is an error only when nothing is left. A command file that cannot be read (too large, unreadable) is listed with the reason and never expands; a symlinked file is skipped.
- **Expansion:** when a user message is exactly `/name [args]`, `handleSendAgentMessageRequest` sends the rendered template instead (`$ARGUMENTS`, or the command default when empty). Agent-to-agent messages and agents where UtraCode is off are never expanded. The typed text is replaced, not echoed, so the timeline shows the expanded prompt.
- Commands are read on every listing and send, so an edit applies at once. Agents save project commands with `write_project_command`; a name a skill already uses is refused.

## Skills

A skill is a set of instructions for one kind of task that both the user and the agent can call. Skills come in two layers: `.alp/skills/<name>/SKILL.md` at the project root, then `<host root>/skills/<name>/SKILL.md`; nothing is bundled yet. The Alp skills such as `alp-handoff` are still installed into the providers' own skill directories ([orchestration skills](../public-docs/skills.md)).

- **Format:** the Agent Skills layout. `SKILL.md` starts with `name` (optional, must match the directory) and `description`, then the instructions. Other files in the directory (references, scripts, templates) ship with it. Other header keys are ignored, `allowed-tools` included: a checkout cannot pre-approve tools for itself.
- **Every provider:** Alp reads the skills itself, so Codex, OpenCode, Pi and Copilot get them like Claude. The launch prompt lists each skill's name and description, never its body (`createSkillsLaunchPrompts`, at most 50), for every interactive agent where UtraCode is on. The agent loads a skill with `read_project_skill`, which also lists and reads the skill's files and returns the skill directory for running its scripts. Skills are read again on every launch and resume.
- **The user:** `/name args` in the composer (`kind: "skill"` in `list_commands_response`) becomes the request followed by the skill's instructions and file list.
- **Roles:** an agent's `AGENT.md` or a workflow's header can name skills (`skills: [house-style]`). A Worker taking that role, or a workflow script step running that agent, gets those skills' instructions and file lists preloaded in its system prompt (`roleSkillsSection`) rather than listed. A named skill that does not exist fails the `create_worker` call.
- **Saving:** `write_project_skill` writes `SKILL.md` and the files a skill ships into `.alp/skills/<name>/` at the project root, through the daemon like the other project-layer tools. File paths stay inside the skill, without `..` or hidden segments; a command's name, bundled ones included, is refused.
- **Names:** a skill that shares a name with a slash command is unusable and the prompt says why; `/name` is the command. A provider's own skill or command of the same name is hidden from the composer list. Alp does not read `.claude/skills` or `.agents/skills`, so keep a skill in one place: a provider that discovers its own skills sees both copies.
- The [Bot](bot.md) gets the skills and commands of its own directory's `.alp/` and the host's, never those of the project it delegates to.

## App

`packages/app/src/utracode/` renders one section on the host settings page, gated by `useHostFeature(serverId, "utracode")`.

- **Default and opt-in:** one switch for the host default (`set_enabled_by_default`; shown only when the snapshot carries `enabledByDefault`, so an older host keeps per-workspace opt-in) and one choice per workspace: host default, On or Off. The choice patches `workspace.metadata.utracode` (`true`, `false`, or `null` to inherit) through `workspace.metadata.update`. Both writes invalidate the cached slash command lists so composers update at once; another client's change is picked up only when its cache goes stale (10 minutes) or the composer remounts.
- **Main mode default** writes `mainMode` to the host `settings.json` (op `set_main_mode`), the mode a Main's UtraCode button starts in ([Main mode](#main-mode)). It shows only when `server_info.features.utracodeMainMode` is set and the snapshot carries `mainMode`. A per-workspace override (`utracodeMainMode` metadata) has no UI yet.
- **Providers** write `disabledProviders` to the host `settings.json` (`utracode.library.apply_change`, op `set_disabled_providers`).
- **Library** lists agents, workflows and scripts with their layer, then commands and skills (read only, from the snapshot's optional `commands` and `skills`, so an older host shows none). Editing a project or bundled entry saves a host copy that overrides it; deleting a host copy restores the bundled one. A host copy keeps the agent's or workflow's `skills`. The app never writes the project layer; only the agent tools do.
- **Runs** poll `utracode.runs.list` every 4 seconds for the chosen workspace. A run that ended asking for a decision shows its questions and an answer box; resume sends the answer as `decisions`. Run rows link to the caller and the last Worker.

The strings live in a separate `utracode` i18n namespace and ship in English only: `i18n/resources.test.ts` holds each locale to parity and a translated-string threshold, so the copy is translated in one pass later.

## Session prompts

`AgentManager` takes a `launchPrompts` callback (`utracode/launch-prompts.ts`) that runs on every interactive session open, so no plugin hook is involved. An opted-in Main gets `MAIN_INSTRUCTIONS` and the text of its current [mode](#main-mode); every UtraCode tier gets the disabled-provider notice built from `settings.json`. Workers keep their tier text in the system prompt `create_worker` built.

## The old plugin

If the UtraCode plugin is still installed, its agent tools named `create_worker`, `read_workflow` or `read_agent_reference` are skipped in favour of the native ones (`UTRACODE_NATIVE_TOOL_NAMES`). Its `agent.open.before` hook also appends Main, Worker-tier and provider-notice prompts. For a UtraCode session the daemon drops plugin prompts that start with the prefixes in `SUPERSEDED_PLUGIN_PROMPT_PREFIXES` and uses its own, so nothing repeats. Its other hooks still run. Remove the plugin when you switch.

The plugin's data stays usable. `<home>/plugin-data/utracode` is the host root (overrides, `settings.json`, `runs/`) until `<home>/utracode` has its own `agents/`, `workflows/` or `settings.json`; a native directory that only holds `runs/` does not move the root. Old runs are listed in the UI. They have no stored request, so they cannot be resumed from the UI, and a native `resumeFromRunId` re-runs their steps because the cache keys differ.
