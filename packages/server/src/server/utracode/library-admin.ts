import path from "node:path";
import { stringify } from "yaml";
import type {
  UtracodeAgentDefinition,
  UtracodeGuideDefinition,
  UtracodeLibraryChange,
} from "@alp/protocol/messages";
import {
  bundledAgentSources,
  bundledWorkflowScripts,
  bundledWorkflowSources,
} from "./bundled.gen.js";
import {
  DefinitionError,
  MAX_FILE_BYTES,
  SLUG_PATTERN,
  guideBody,
  parseAgentSource,
  parseGuideSource,
  type AgentDefinition,
  type GuideDefinition,
} from "./definitions.js";
import { removeContained, writeContained } from "./workflow/contained-io.js";
import { listDirectoryNames, readContainedFile } from "./files.js";
import { PROJECT_LIBRARY_DIRECTORY, type LibrarySource, type UtracodeLibrary } from "./library.js";
import { prepareWorkflow } from "./workflow/source.js";
import type { ResolvedSlashCommand } from "./commands.js";
import { parseSkillSource, SKILL_FILE } from "./skills.js";
import { parseUtracodeMainMode } from "./main-mode.js";

// Ids the plugin kept for the generic Worker role and the shared references directory.
const RESERVED_AGENT_IDS = new Set(["worker", "references"]);
const PROVIDERS = ["codex", "claude"] as const;

export class LibraryChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryChangeError";
  }
}

export interface EntrySummary {
  kind: "agent" | "guide" | "script";
  id: string;
  title: string;
  description: string;
  source: LibrarySource;
  overridesBundled: boolean;
  error?: string;
}

function assertId(id: string, label: string): void {
  if (!SLUG_PATTERN.test(id) || id.length > 64) {
    throw new LibraryChangeError(
      `${label} must be a lowercase slug of at most 64 characters, for example code-review.`,
    );
  }
}

export function toAgentDefinition(definition: AgentDefinition) {
  return {
    id: definition.id,
    name: definition.name,
    notes: definition.notes,
    mode: definition.mode ?? "default",
    ...(definition.provider ? { provider: definition.provider } : {}),
    ...(definition.model ? { model: definition.model } : {}),
    ...(definition.effort ? { effort: definition.effort } : {}),
    tools: definition.tools,
    disallowedTools: definition.disallowedTools,
    skills: definition.skills,
    systemPrompt: definition.systemPrompt,
  };
}

export function toGuideDefinition(guide: GuideDefinition) {
  return {
    id: guide.id,
    description: guide.description,
    agent: guide.agent,
    team: guide.team,
    skills: guide.skills,
    content: guide.content.trimStart().startsWith("---")
      ? guideBody(guide.content).trim()
      : guide.content,
  };
}

/** The agent file as saved on the host. */
function serializeAgent(agent: UtracodeAgentDefinition): string {
  const metadata = stringify({
    name: agent.id,
    displayName: agent.name,
    description: agent.notes,
    ...(agent.tools.length ? { tools: agent.tools } : {}),
    ...(agent.disallowedTools.length ? { disallowedTools: agent.disallowedTools } : {}),
    ...(agent.skills?.length ? { skills: agent.skills } : {}),
    mode: agent.mode,
    ...(agent.provider ? { provider: agent.provider } : {}),
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.effort ? { effort: agent.effort } : {}),
  });
  return `---\n${metadata}---\n\n${agent.systemPrompt.trim()}\n`;
}

function serializeGuide(guide: UtracodeGuideDefinition): string {
  const metadata = stringify({
    description: guide.description,
    agent: guide.agent,
    ...(guide.team.length ? { team: guide.team } : {}),
    ...(guide.skills?.length ? { skills: guide.skills } : {}),
  });
  return `---\n${metadata}---\n\n${guide.content.trim()}\n`;
}

/**
 * Where a save lands: `segments` under `base`. Every segment is created or checked as a real
 * directory, so a project's `.alp` cannot redirect a write through a symlink.
 */
interface WriteTarget {
  base: string;
  segments: string[];
}

export type SaveAgentInput = UtracodeAgentDefinition;
export type SaveGuideInput = UtracodeGuideDefinition;

export function createLibraryAdmin(library: UtracodeLibrary) {
  async function summaries(cwd: string): Promise<EntrySummary[]> {
    const root = await library.hostRoot();
    const hostAgentIds = (await listDirectoryNames(path.join(root, "agents"))).filter((id) =>
      SLUG_PATTERN.test(id),
    );
    const repoAgentIds = (await library.listProjectAgentIds(cwd)).filter((id) =>
      SLUG_PATTERN.test(id),
    );
    const agentIds = new Set([
      ...Object.keys(bundledAgentSources),
      ...hostAgentIds,
      ...repoAgentIds,
    ]);
    agentIds.delete("worker");
    agentIds.delete("references");
    const entries: EntrySummary[] = [];
    for (const id of [...agentIds].sort()) {
      try {
        const found = await library.resolveAgent(id, cwd);
        if (!found) continue;
        entries.push({
          kind: "agent",
          id,
          title: found.definition.name,
          description: found.definition.notes,
          source: found.source,
          overridesBundled: found.source !== "bundled" && id in bundledAgentSources,
        });
      } catch (error) {
        entries.push({
          kind: "agent",
          id,
          title: id,
          description: "",
          source: hostAgentIds.includes(id) ? "host" : "repo",
          overridesBundled: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const guide of await library.listGuides(cwd)) {
      entries.push({
        kind: "guide",
        id: guide.id,
        title: guide.id,
        description: guide.description,
        source: guide.source,
        overridesBundled: guide.source !== "bundled" && guide.id in bundledWorkflowSources,
        ...(guide.error ? { error: guide.error } : {}),
      });
    }
    for (const script of await library.listScripts(cwd)) {
      entries.push({
        kind: "script",
        id: script.id,
        title: script.id,
        description: "",
        source: script.source,
        overridesBundled: script.source !== "bundled" && script.id in bundledWorkflowScripts,
      });
    }
    return entries;
  }

  async function getEntry(cwd: string, kind: EntrySummary["kind"], id: string) {
    assertId(id, "ID");
    if (kind === "agent") {
      const found = await library.resolveAgent(id, cwd);
      return found
        ? { source: found.source, agent: toAgentDefinition(found.definition) }
        : undefined;
    }
    if (kind === "guide") {
      const found = await library.resolveGuide(id, cwd);
      return found ? { source: found.source, guide: toGuideDefinition(found.guide) } : undefined;
    }
    const content = await readScript(cwd, id);
    return content ? { source: content.source, script: { id, content: content.text } } : undefined;
  }

  async function readScript(
    cwd: string,
    id: string,
  ): Promise<{ source: LibrarySource; text: string } | undefined> {
    const repo = await library.projectScript(id, cwd);
    if (repo !== undefined) return { source: "repo", text: repo };
    const host = await library.customScript(id);
    if (host !== undefined) return { source: "host", text: host };
    const bundled = bundledWorkflowScripts[id];
    return bundled === undefined ? undefined : { source: "bundled", text: bundled };
  }

  async function agentExists(id: string, cwd: string): Promise<boolean> {
    return (await library.resolveAgent(id, cwd).catch(() => undefined)) !== undefined;
  }

  async function saveAgent(
    target: WriteTarget,
    change: { agent: SaveAgentInput; overwrite: boolean },
  ): Promise<string[]> {
    const { agent } = change;
    assertId(agent.id, "Agent ID");
    if (RESERVED_AGENT_IDS.has(agent.id))
      throw new LibraryChangeError(`ID "${agent.id}" is reserved.`);
    validateModelProvider(agent);
    const text = serializeAgent(agent);
    try {
      parseAgentSource(agent.id, text);
    } catch (error) {
      throw new LibraryChangeError(
        error instanceof DefinitionError ? error.message : String(error),
      );
    }
    const segments = [...target.segments, "agents", agent.id, "AGENT.md"];
    await write(target.base, segments, text, change.overwrite);
    return segments;
  }

  async function saveGuide(
    target: WriteTarget,
    cwd: string,
    change: { guide: SaveGuideInput; overwrite: boolean },
  ): Promise<string[]> {
    const { guide } = change;
    assertId(guide.id, "Workflow ID");
    if (guide.content.trim().length === 0)
      throw new LibraryChangeError("The workflow text cannot be empty.");
    for (const id of [
      guide.agent,
      ...guide.team.map((member: { agent: string }) => member.agent),
    ]) {
      if (id !== "worker" && !(await agentExists(id, cwd))) {
        throw new LibraryChangeError(`Agent "${id}" does not exist on this host.`);
      }
    }
    const text = serializeGuide(guide);
    try {
      parseGuideSource(guide.id, text);
    } catch (error) {
      throw new LibraryChangeError(error instanceof Error ? error.message : String(error));
    }
    const segments = [...target.segments, "workflows", `${guide.id}.md`];
    await write(target.base, segments, text, change.overwrite);
    return segments;
  }

  async function write(base: string, segments: string[], text: string, overwrite: boolean) {
    await writeContained(base, segments, text, overwrite, MAX_FILE_BYTES);
  }

  /**
   * Saves into `<project root>/.alp`, the project layer every workspace of the project reads. A
   * project agent cannot use mode bypass, the same rule as when it is read.
   */
  async function saveProjectAgent(
    cwd: string,
    change: { agent: SaveAgentInput; overwrite: boolean },
  ): Promise<string> {
    if (change.agent.mode === "bypass") {
      throw new LibraryChangeError(
        "Project agents cannot use mode bypass. Use default or auto; bypass is for host agents only.",
      );
    }
    const base = await library.projectRoot(cwd);
    return path.join(base, ...(await saveAgent(projectTarget(base), change)));
  }

  async function saveProjectGuide(
    cwd: string,
    change: { guide: SaveGuideInput; overwrite: boolean },
  ): Promise<string> {
    const base = await library.projectRoot(cwd);
    return path.join(base, ...(await saveGuide(projectTarget(base), cwd, change)));
  }

  /** Saves `.alp/commands/<name>.md` at the project root. A skill of the same name is refused. */
  async function saveProjectCommand(
    cwd: string,
    change: {
      command: {
        name: string;
        description?: string;
        argumentHint?: string;
        argumentDefault?: string;
        template: string;
      };
      overwrite: boolean;
    },
  ): Promise<string> {
    const { command } = change;
    assertId(command.name, "Command name");
    if (!command.template.trim())
      throw new LibraryChangeError("The command template cannot be empty.");
    if ((await library.listSkills(cwd)).some((skill) => skill.name === command.name)) {
      throw new LibraryChangeError(
        `A skill is already named ${command.name}; a command and a skill cannot share a name.`,
      );
    }
    const metadata = stringify({
      ...(command.description?.trim() ? { description: command.description.trim() } : {}),
      ...(command.argumentHint?.trim() ? { argumentHint: command.argumentHint.trim() } : {}),
      ...(command.argumentDefault?.trim()
        ? { argumentDefault: command.argumentDefault.trim() }
        : {}),
    });
    const text =
      metadata.trim() === "{}"
        ? `${command.template.trim()}\n`
        : `---\n${metadata}---\n${command.template.trim()}\n`;
    const base = await library.projectRoot(cwd);
    const segments = [PROJECT_LIBRARY_DIRECTORY, "commands", `${command.name}.md`];
    await write(base, segments, text, change.overwrite);
    return path.join(base, ...segments);
  }

  /**
   * Saves `.alp/skills/<name>/SKILL.md` and the files it ships at the project root. A command of
   * the same name, bundled ones included, is refused.
   */
  async function saveProjectSkill(
    cwd: string,
    change: {
      skill: {
        name: string;
        description: string;
        instructions: string;
        files?: readonly { path: string; content: string }[];
      };
      overwrite: boolean;
    },
  ): Promise<string> {
    const { skill } = change;
    assertId(skill.name, "Skill name");
    if ((await library.listCommands(cwd)).some((entry) => commandName(entry) === skill.name)) {
      throw new LibraryChangeError(
        `A slash command is already named /${skill.name}; a command and a skill cannot share a name.`,
      );
    }
    const text = `---\n${stringify({ name: skill.name, description: skill.description.trim() })}---\n\n${skill.instructions.trim()}\n`;
    try {
      parseSkillSource(skill.name, text);
    } catch (error) {
      throw new LibraryChangeError(error instanceof Error ? error.message : String(error));
    }
    const files = skill.files ?? [];
    if (files.length > MAX_SKILL_FILES) {
      throw new LibraryChangeError(`A skill can ship at most ${MAX_SKILL_FILES} files at once.`);
    }
    const fileSegments = files.map((file) => skillFileSegments(file.path));
    const base = await library.projectRoot(cwd);
    const dir = [PROJECT_LIBRARY_DIRECTORY, "skills", skill.name];
    await write(base, [...dir, SKILL_FILE], text, change.overwrite);
    for (const [index, file] of files.entries()) {
      await write(base, [...dir, ...(fileSegments[index] ?? [])], file.content, change.overwrite);
    }
    return path.join(base, ...dir);
  }

  async function saveScript(
    root: string,
    change: Extract<UtracodeLibraryChange, { op: "save_script" }>,
  ): Promise<void> {
    const { script } = change;
    assertId(script.id, "Script ID");
    try {
      prepareWorkflow(script.content);
    } catch (error) {
      throw new LibraryChangeError(
        `Invalid script. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await writeContained(
      root,
      ["workflows", `${script.id}.workflow.js`],
      script.content,
      change.overwrite,
      MAX_FILE_BYTES,
    );
  }

  async function deleteEntry(
    root: string,
    change: Extract<UtracodeLibraryChange, { op: "delete" }>,
  ) {
    assertId(change.id, "ID");
    const removed =
      change.kind === "agent"
        ? await removeContained(root, ["agents", change.id, "AGENT.md"], true)
        : await removeContained(root, [
            "workflows",
            change.kind === "guide" ? `${change.id}.md` : `${change.id}.workflow.js`,
          ]);
    if (!removed) throw new LibraryChangeError("There is no host copy to delete.");
  }

  async function setDisabledProviders(root: string, requested: readonly string[]) {
    const providers = [...new Set(requested)];
    if (providers.some((provider) => !(PROVIDERS as readonly string[]).includes(provider))) {
      throw new LibraryChangeError("Providers must be codex or claude.");
    }
    if (PROVIDERS.every((provider) => providers.includes(provider))) {
      throw new LibraryChangeError("At least one provider must stay on.");
    }
    await writeSettings(root, { disabledProviders: providers });
  }

  async function setEnabledByDefault(root: string, enabled: boolean) {
    await writeSettings(root, { enabledByDefault: enabled });
  }

  /** The mode a Main's UtraCode button starts in, for workspaces without their own. */
  async function setMainMode(root: string, mode: string) {
    const parsed = parseUtracodeMainMode(mode);
    if (!parsed) throw new LibraryChangeError("The mode must be flexible or workflow-first.");
    await writeSettings(root, { mainMode: parsed });
  }

  /** Merges into `settings.json` so one setting never erases another. */
  async function writeSettings(root: string, patch: Record<string, unknown>) {
    let current: Record<string, unknown> = {};
    try {
      const text = await readContainedFile(root, "settings.json");
      const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        current = parsed as Record<string, unknown>;
      }
    } catch {
      // An unreadable file is replaced by the new value.
    }
    await writeContained(
      root,
      ["settings.json"],
      `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`,
      true,
      MAX_FILE_BYTES,
    );
  }

  async function apply(change: UtracodeLibraryChange, cwd: string): Promise<void> {
    const root = await library.hostRoot();
    switch (change.op) {
      case "save_agent":
        await saveAgent({ base: root, segments: [] }, change);
        return;
      case "save_guide":
        await saveGuide({ base: root, segments: [] }, cwd, change);
        return;
      case "save_script":
        return saveScript(root, change);
      case "delete":
        return deleteEntry(root, change);
      case "set_disabled_providers":
        return setDisabledProviders(root, change.providers);
      case "set_enabled_by_default":
        return setEnabledByDefault(root, change.enabled);
      case "set_main_mode":
        return setMainMode(root, change.mode);
    }
  }

  return {
    summaries,
    getEntry,
    apply,
    saveProjectAgent,
    saveProjectGuide,
    saveProjectCommand,
    saveProjectSkill,
  };
}

const MAX_SKILL_FILES = 20;

/** A file path inside a skill: relative, no `..`, not the SKILL.md the tool writes itself. */
function skillFileSegments(file: string): string[] {
  const segments = file.split("/");
  if (
    file.startsWith("/") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    segments.some((segment) => segment.startsWith(".")) ||
    file === SKILL_FILE
  ) {
    throw new LibraryChangeError(
      `Skill file "${file}" must be a relative path inside the skill, such as references/format.md, without hidden or .. segments, and not ${SKILL_FILE}.`,
    );
  }
  return segments;
}

function commandName(entry: ResolvedSlashCommand): string {
  return entry.status === "ok" ? entry.command.name : entry.name;
}

function projectTarget(base: string): WriteTarget {
  return { base, segments: [PROJECT_LIBRARY_DIRECTORY] };
}

function validateModelProvider(agent: { provider?: string; model?: string }): void {
  const qualified = agent.model?.match(/^(codex|claude)\/(.+)$/)?.[1];
  if (agent.provider && qualified && agent.provider !== qualified) {
    throw new LibraryChangeError(
      `Provider "${agent.provider}" conflicts with the "${qualified}" prefix of the model.`,
    );
  }
}

export type LibraryAdmin = ReturnType<typeof createLibraryAdmin>;
