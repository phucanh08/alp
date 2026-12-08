# Project memory

Each project keeps a memory that every agent in it reads: `.alp/memory/` in the project's root checkout. It holds a `MEMORY.md` index and Markdown topic files. Code: `packages/server/src/server/project-memory/`. UtraCode agents and workflows live next to it in `.alp/agents/` and `.alp/workflows/`, committed rather than ignored; see [UtraCode layers](utracode.md#layers).

Topic files start with a YAML header, then the body. `MEMORY.md` has no header.

```markdown
---
name: Lint after changes
description: Always run lint after every change
metadata:
  type: rule
---

Run `npm run lint` after every change, and fix what it reports.
```

`name` and `description` are required single lines; `metadata` is an optional map. `write_project_memory` takes them as fields and writes the header itself, so agents never hand-format YAML. A header written inside `content` is accepted when the fields are absent.

## How agents get it

When an interactive agent opens in a workspace of the project, the daemon appends the `MEMORY.md` index, every topic's header (file, name, description, metadata), the folder path and the rules for saving to its system prompt (`createProjectMemoryLaunchPrompts`, combined with the UtraCode prompts in `bootstrap.ts`). Topic bodies are never in the prompt: the agent picks topics by their description and reads the body with `read_project_memory`. `list_project_memory` returns the same headers mid-session. The memory is read again on every launch and resume, so a running agent does not see edits until its next launch.

A topic whose header is missing or invalid is listed with the problem, so the next agent that touches it rewrites it.

The index is capped at 200 lines and 25 KB in the prompt, the same limits Claude Code uses for its own `MEMORY.md`, and the prompt lists at most 60 topic headers. A single file is capped at 64 KB.

A memory that fails to load becomes a one-line notice in the prompt instead of a failed launch.

## Why the root, and why tools

- **Root checkout, not the workspace.** A worktree workspace resolves to its project's `rootPath`, so all workspaces of a project share one memory. A per-worktree copy would fork on every branch.
- **Writes go through Alp tools.** `list_project_memory`, `read_project_memory`, `write_project_memory` and `delete_project_memory` write as the daemon. An agent in a worktree writing to the root checkout with its own file tools would hit Codex's sandbox and Claude's outside-the-folder prompts. The prompt tells agents not to edit the files directly.
- **One switch: UtraCode's.** Memory is on where UtraCode is on (`resolveTier` in `utracode/opt-in.ts`): on by default, off for a workspace with `utracode: false` or a host with `enabledByDefault: false`. The tools are in the internal `memory` group, like `speak`, so no `daemon.tools.groups` key turns them off separately; `daemon.tools.enabled` still does.

## Safety

- File names are plain `*.md` names with no folders. Hidden files and other extensions are ignored.
- `.alp`, `.alp/memory` and the file itself must not be symlinks. A checkout cannot point memory reads into the agent's prompt, or writes, outside itself.
- Memory stays on the machine. The first write creates `.alp/memory/.gitignore` containing `*`, so git ignores the folder, that file included, without Alp editing the repository's own `.gitignore`. An existing `.gitignore` there is left alone. The prompt tells agents never to save secrets.

## Not yet

- No app UI. Read and edit the files in the Explorer, or ask an agent.
- The [Bot](bot.md) keeps its own memory in `~/alp-bot/`, always on, and does not get project memory or the memory tools: its hidden `~/alp-bot` workspace is not a user project. Workers the Bot creates in a project do get that project's memory.
