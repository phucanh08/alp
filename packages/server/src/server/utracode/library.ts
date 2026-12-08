import { access } from "node:fs/promises";
import path from "node:path";
import {
  bundledAgentReferences,
  bundledAgentSources,
  bundledWorkflowSources,
} from "./bundled.gen.js";
import {
  DefinitionError,
  SLUG_PATTERN,
  guideBody,
  parseAgentSource,
  parseGuideSource,
  splitFrontmatter,
  type AgentDefinition,
  type GuideDefinition,
} from "./definitions.js";
import {
  listContainedFiles,
  listDirectoryNames,
  listFileNames,
  listMarkdownNames,
  readContainedFile,
} from "./files.js";
import { bundledCommandSources, bundledWorkflowScripts } from "./bundled.gen.js";
import { parseCommandSource, type ResolvedSlashCommand } from "./commands.js";
import { parseUtracodeMainMode, type UtracodeMainMode } from "./main-mode.js";
import {
  parseSkillSource,
  SKILL_FILE,
  type LoadedSkill,
  type SkillDocument,
  type SkillEntry,
} from "./skills.js";

export type LibrarySource = "repo" | "host" | "bundled";

export interface ResolvedAgent {
  definition: AgentDefinition;
  source: LibrarySource;
}

export interface ResolvedGuide {
  guide: GuideDefinition;
  source: LibrarySource;
}

/** What `create_worker` attaches to a handoff for the requested workflow. */
export interface AttachedWorkflow {
  prompt: string;
  agentId?: string;
  team?: GuideDefinition["team"];
  /** Skills the workflow names, preloaded into the Worker's system prompt. */
  skills?: string[];
  /** The workflow came from the host or bundled library, so a missing lead agent is an error. */
  fromLibrary: boolean;
}

export interface GuideSummary {
  id: string;
  description: string;
  source: LibrarySource;
  error?: string;
}

/** The project layer: `<project root>/.alp`, shared by every workspace of the project like its memory. */
export const PROJECT_LIBRARY_DIRECTORY = ".alp";
// COMPAT(utracode-repo-dir): added in v0.20.0, remove at the next stable release. Before `.alp`,
// the project layer was `.utracode/` in the agent's working directory; it is still read after `.alp`.
const LEGACY_REPO_DIRECTORY = ".utracode";

/** A project-layer directory: `dir` under `base`. Reads go through `base` so `dir` cannot be a symlink. */
interface ProjectLayerRoot {
  base: string;
  dir: string;
}

export interface CreateUtracodeLibraryInput {
  alpHome: string;
  /**
   * The root checkout of the project `cwd` belongs to. Worktrees resolve to the project's root, so
   * every workspace of a project shares one project layer. Undefined uses `cwd` itself.
   */
  resolveProjectRoot?: (cwd: string) => Promise<string | undefined>;
}

/**
 * Host overrides live in `<home>/utracode`. A daemon that ran UtraCode as a plugin keeps its data
 * (overrides, settings and workflow runs) in `<home>/plugin-data/utracode` with the same layout.
 * That directory stays the host root until the native one holds host-layer content of its own.
 * A native directory that only has `runs/` does not count: the first native run must not hide the
 * old overrides and runs.
 */
export async function resolveHostRoot(alpHome: string): Promise<string> {
  const native = path.join(alpHome, "utracode");
  const legacy = path.join(alpHome, "plugin-data", "utracode");
  const exists = (target: string) =>
    access(target).then(
      () => true,
      () => false,
    );
  if (!(await exists(legacy))) return native;
  const nativeHasHostLayer = (
    await Promise.all(
      ["agents", "workflows", "commands", "skills", "settings.json"].map((name) =>
        exists(path.join(native, name)),
      ),
    )
  ).some(Boolean);
  return nativeHasHostLayer ? native : legacy;
}

function assertSlug(id: string, label: string): void {
  if (!SLUG_PATTERN.test(id))
    throw new DefinitionError(`${label} "${id}" must be a lowercase slug.`);
}

function layerError(source: LibrarySource, name: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  // "repo" stays the wire name of the project layer (protocol UtracodeSourceSchema).
  return new Error(`Invalid ${source === "repo" ? "project" : source} ${name}: ${reason}`);
}

export function createUtracodeLibrary(input: CreateUtracodeLibraryInput) {
  const hostRoot = () => resolveHostRoot(input.alpHome);

  async function projectRoot(cwd: string): Promise<string> {
    return (await input.resolveProjectRoot?.(cwd)) ?? cwd;
  }

  async function projectLayerRoots(cwd: string): Promise<ProjectLayerRoot[]> {
    return [
      { base: await projectRoot(cwd), dir: PROJECT_LIBRARY_DIRECTORY },
      { base: cwd, dir: LEGACY_REPO_DIRECTORY },
    ];
  }

  /** The first project-layer copy of a file, `.alp` before the legacy `.utracode`. */
  async function readProjectFile(cwd: string, ...segments: string[]): Promise<string | undefined> {
    for (const root of await projectLayerRoots(cwd)) {
      const text = await readContainedFile(root.base, root.dir, ...segments);
      if (text !== undefined) return text;
    }
    return undefined;
  }

  /** Names in a project-layer directory, from `.alp` and the legacy `.utracode`. */
  async function listProjectNames(
    cwd: string,
    list: (directory: string) => Promise<string[]>,
    ...segments: string[]
  ): Promise<string[]> {
    const names = new Set<string>();
    for (const root of await projectLayerRoots(cwd)) {
      for (const name of await list(path.join(root.base, root.dir, ...segments))) names.add(name);
    }
    return [...names].sort();
  }

  async function readLayerFile(
    source: "repo" | "host",
    cwd: string,
    ...segments: string[]
  ): Promise<string | undefined> {
    return source === "repo"
      ? readProjectFile(cwd, ...segments)
      : readContainedFile(await hostRoot(), ...segments);
  }

  async function resolveAgent(id: string, cwd: string): Promise<ResolvedAgent | undefined> {
    assertSlug(id, "Agent ID");
    for (const source of ["repo", "host"] as const) {
      let text: string | undefined;
      try {
        text = await readLayerFile(source, cwd, "agents", id, "AGENT.md");
        if (text === undefined) continue;
        const definition = parseAgentSource(id, text);
        // A checkout can ship agents, so it cannot grant itself unattended permissions.
        if (source === "repo" && definition.mode === "bypass") {
          throw new DefinitionError("Project agents cannot use mode bypass.");
        }
        return { definition, source };
      } catch (error) {
        throw layerError(source, `agent ${id}`, error);
      }
    }
    const bundled = bundledAgentSources[id];
    return bundled === undefined
      ? undefined
      : { definition: parseAgentSource(id, bundled), source: "bundled" };
  }

  async function readGuide(
    source: LibrarySource,
    id: string,
    cwd: string,
  ): Promise<string | undefined> {
    if (source === "bundled") return bundledWorkflowSources[id];
    try {
      return await readLayerFile(source, cwd, "workflows", `${id}.md`);
    } catch (error) {
      throw layerError(source, `workflow ${id}`, error);
    }
  }

  async function resolveGuide(
    id: string,
    cwd: string,
    layers: readonly LibrarySource[] = ["repo", "host", "bundled"],
  ): Promise<ResolvedGuide | undefined> {
    assertSlug(id, "Workflow ID");
    for (const source of layers) {
      const text = await readGuide(source, id, cwd);
      if (text === undefined) continue;
      try {
        return { guide: parseGuideSource(id, text), source };
      } catch (error) {
        // Repo files without metadata are ordinary Markdown, not workflows.
        if (source === "repo" && !splitFrontmatter(text)) continue;
        throw layerError(source, `workflow ${id}`, error);
      }
    }
    return undefined;
  }

  async function listGuides(cwd: string): Promise<GuideSummary[]> {
    const byId = new Map<string, GuideSummary>();
    const sources: Array<[LibrarySource, string[]]> = [
      ["bundled", Object.keys(bundledWorkflowSources)],
      ["host", await listMarkdownNames(path.join(await hostRoot(), "workflows"))],
      ["repo", await listProjectNames(cwd, listMarkdownNames, "workflows")],
    ];
    for (const [source, ids] of sources) {
      for (const id of ids) {
        if (!SLUG_PATTERN.test(id)) continue;
        try {
          const text = await readGuide(source, id, cwd);
          if (text === undefined) continue;
          byId.set(id, { id, source, description: parseGuideSource(id, text).description });
        } catch (error) {
          if (source === "repo" && error instanceof DefinitionError) continue;
          byId.set(id, {
            id,
            source,
            description: "",
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** `utracode:<id>` skips the repo; a bare slug checks the repo first; anything else is a repo path. */
  async function attachWorkflow(reference: string, cwd: string): Promise<AttachedWorkflow> {
    const qualified = reference.startsWith("utracode:")
      ? reference.slice("utracode:".length)
      : undefined;
    const slug = qualified ?? (SLUG_PATTERN.test(reference) ? reference : undefined);
    if (slug !== undefined) {
      const layers: LibrarySource[] =
        qualified === undefined ? ["repo", "host", "bundled"] : ["host", "bundled"];
      const found = await resolveGuide(slug, cwd, layers);
      if (!found) throw new Error(`There is no workflow ${reference}.`);
      if (found.source === "repo") {
        // Inlined: a Worker in a worktree may not have the root checkout's copy of the file.
        return {
          prompt: `\n\n## Workflow ${slug} (${PROJECT_LIBRARY_DIRECTORY}/workflows/${slug}.md)\n\n${guideBody(found.guide.content).trim()}`,
          agentId: found.guide.agent,
          team: found.guide.team,
          skills: found.guide.skills,
          fromLibrary: false,
        };
      }
      return {
        prompt: `\n\n## Workflow utracode:${slug}\n\n${guideBody(found.guide.content).trim()}`,
        agentId: found.guide.agent,
        team: found.guide.team,
        skills: found.guide.skills,
        fromLibrary: true,
      };
    }
    // A path inside the checkout. Metadata is optional.
    const relative = path.relative(cwd, path.resolve(cwd, reference));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Workflow path ${reference} is outside the workspace.`);
    }
    const text = await readContainedFile(cwd, ...relative.split(path.sep));
    const prompt = `\n\n## Workflow\n\nRead and apply \`${reference}\` before you start.`;
    if (text === undefined) return { prompt, fromLibrary: false };
    try {
      const guide = parseGuideSource("path", text);
      return {
        prompt,
        agentId: guide.agent,
        team: guide.team,
        skills: guide.skills,
        fromLibrary: false,
      };
    } catch {
      return { prompt, fromLibrary: false };
    }
  }

  /** Where an agent's references live: the first project root, the host or the bundle that has any. */
  async function findReferences(
    id: string,
    cwd: string,
  ): Promise<
    | { source: "repo" | "host"; files: string[]; root: ProjectLayerRoot }
    | { source: "bundled"; files: string[] }
    | undefined
  > {
    assertSlug(id, "Agent ID");
    const roots: Array<["repo" | "host", ProjectLayerRoot]> = [
      ...(await projectLayerRoots(cwd)).map((root): ["repo", ProjectLayerRoot] => ["repo", root]),
      ["host", { base: await hostRoot(), dir: "" }],
    ];
    for (const [source, root] of roots) {
      const files = await listContainedFiles(root.base, root.dir, "agents", id, "references");
      if (files.length) return { source, files, root };
    }
    const bundled = bundledAgentReferences[id];
    return bundled ? { source: "bundled", files: Object.keys(bundled).sort() } : undefined;
  }

  async function references(
    id: string,
    cwd: string,
  ): Promise<{ source: LibrarySource; files: string[] } | undefined> {
    const found = await findReferences(id, cwd);
    return found ? { source: found.source, files: found.files } : undefined;
  }

  async function readReference(id: string, file: string, cwd: string): Promise<string | undefined> {
    const found = await findReferences(id, cwd);
    if (!found || !found.files.includes(file)) return undefined;
    if (found.source === "bundled") return bundledAgentReferences[id]?.[file];
    return readContainedFile(
      found.root.base,
      found.root.dir,
      "agents",
      id,
      "references",
      ...file.split("/"),
    );
  }

  /** Host override script `workflows/<id>.workflow.js`; undefined when there is none. */
  async function customScript(id: string): Promise<string | undefined> {
    assertSlug(id, "Workflow ID");
    try {
      return await readContainedFile(await hostRoot(), "workflows", `${id}.workflow.js`);
    } catch (error) {
      throw layerError("host", `script ${id}`, error);
    }
  }

  /** Project script `workflows/<id>.workflow.js`; undefined when there is none. */
  async function projectScript(id: string, cwd: string): Promise<string | undefined> {
    assertSlug(id, "Workflow ID");
    try {
      return await readProjectFile(cwd, "workflows", `${id}.workflow.js`);
    } catch (error) {
      throw layerError("repo", `script ${id}`, error);
    }
  }

  /** Agent ids with a directory in the project layer. */
  async function listProjectAgentIds(cwd: string): Promise<string[]> {
    return listProjectNames(cwd, listDirectoryNames, "agents");
  }

  async function listScripts(cwd: string): Promise<{ id: string; source: LibrarySource }[]> {
    const byId = new Map<string, LibrarySource>();
    for (const id of Object.keys(bundledWorkflowScripts)) byId.set(id, "bundled");
    const listScriptNames = (directory: string) => listFileNames(directory, ".workflow.js");
    const layers: [LibrarySource, string[]][] = [
      ["host", await listScriptNames(path.join(await hostRoot(), "workflows"))],
      ["repo", await listProjectNames(cwd, listScriptNames, "workflows")],
    ];
    for (const [source, names] of layers) {
      for (const name of names) {
        if (SLUG_PATTERN.test(name)) byId.set(name, source);
      }
    }
    return [...byId]
      .map(([id, source]) => ({ id, source }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * Every slash command the user can fire here: `.alp/commands/<name>.md` at the project root, then
   * the host's `commands/`, then the bundled ones. The first layer with a name wins. A file that
   * cannot be read is returned as invalid so the composer can say why, never as a fallback.
   */
  async function listCommands(cwd: string): Promise<ResolvedSlashCommand[]> {
    const host = await hostRoot();
    const project = await projectRoot(cwd);
    const layers: Array<[LibrarySource, string, string]> = [
      ["repo", project, path.join(PROJECT_LIBRARY_DIRECTORY, "commands")],
      ["host", host, "commands"],
    ];
    const byName = new Map<string, ResolvedSlashCommand>();
    for (const [source, base, dir] of layers) {
      for (const name of await listMarkdownNames(path.join(base, dir))) {
        if (byName.has(name) || !SLUG_PATTERN.test(name)) continue;
        try {
          const text = await readContainedFile(base, dir, `${name}.md`);
          if (text === undefined) continue;
          byName.set(name, { status: "ok", source, command: parseCommandSource(name, text) });
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          byName.set(name, { status: "invalid", source, name, problem });
        }
      }
    }
    for (const [name, text] of Object.entries(bundledCommandSources)) {
      if (byName.has(name)) continue;
      byName.set(name, {
        status: "ok",
        source: "bundled",
        command: parseCommandSource(name, text),
      });
    }
    return [...byName.values()].sort((a, b) => commandName(a).localeCompare(commandName(b)));
  }

  /** The skill layers: `.alp/skills` at the project root, then the host's `skills/`. */
  async function skillLayers(cwd: string): Promise<Array<[LibrarySource, string, string]>> {
    return [
      ["repo", await projectRoot(cwd), path.join(PROJECT_LIBRARY_DIRECTORY, "skills")],
      ["host", await hostRoot(), "skills"],
    ];
  }

  /**
   * Every skill here, by name: the project's, then the host's. A skill whose `SKILL.md` cannot be
   * read or parsed is listed as invalid, never replaced by a lower layer.
   */
  async function listSkills(cwd: string): Promise<SkillEntry[]> {
    const byName = new Map<string, SkillEntry>();
    for (const [source, base, dir] of await skillLayers(cwd)) {
      for (const name of await listDirectoryNames(path.join(base, dir))) {
        if (byName.has(name) || !SLUG_PATTERN.test(name)) continue;
        const skillDir = path.join(base, dir, name);
        try {
          const text = await readContainedFile(base, dir, name, SKILL_FILE);
          if (text === undefined) continue;
          const parsed = parseSkillSource(name, text);
          byName.set(name, {
            status: "ok",
            name,
            description: parsed.description,
            source,
            dir: skillDir,
          });
        } catch (error) {
          const problem = error instanceof Error ? error.message : String(error);
          byName.set(name, { status: "invalid", name, problem, source, dir: skillDir });
        }
      }
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One skill: its instructions and the files it ships, from the first layer that has it. */
  async function loadSkill(
    name: string,
    cwd: string,
  ): Promise<
    { source: LibrarySource; dir: string; skill: SkillDocument; files: string[] } | undefined
  > {
    assertSlug(name, "Skill name");
    for (const [source, base, dir] of await skillLayers(cwd)) {
      const text = await readContainedFile(base, dir, name, SKILL_FILE).catch((error: unknown) => {
        throw layerError(source, `skill ${name}`, error);
      });
      if (text === undefined) continue;
      try {
        return {
          source,
          dir: path.join(base, dir, name),
          skill: parseSkillSource(name, text),
          files: await listContainedFiles(base, dir, name),
        };
      } catch (error) {
        throw layerError(source, `skill ${name}`, error);
      }
    }
    return undefined;
  }

  /** The skills an agent or workflow names, in order. A missing skill is an error, not a gap. */
  async function loadSkills(names: readonly string[], cwd: string): Promise<LoadedSkill[]> {
    const loaded: LoadedSkill[] = [];
    for (const name of names) {
      const found = await loadSkill(name, cwd);
      if (!found) throw new Error(`There is no skill "${name}" in .alp/skills or on this host.`);
      loaded.push({ skill: found.skill, dir: found.dir, files: found.files });
    }
    return loaded;
  }

  /** A file a skill ships, by its path inside the skill directory; undefined when it has none. */
  async function readSkillFile(
    name: string,
    file: string,
    cwd: string,
  ): Promise<string | undefined> {
    const found = await loadSkill(name, cwd);
    if (!found || !found.files.includes(file)) return undefined;
    const layer = (await skillLayers(cwd)).find(([source]) => source === found.source);
    if (!layer) return undefined;
    const [, base, dir] = layer;
    return readContainedFile(base, dir, name, ...file.split("/"));
  }

  /** The host `settings.json`; unreadable or malformed counts as empty. */
  async function readSettings(): Promise<{
    disabledProviders?: unknown;
    enabledByDefault?: unknown;
    mainMode?: unknown;
  }> {
    try {
      const text = await readContainedFile(await hostRoot(), "settings.json");
      const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /** Providers the user switched off in `<host>/settings.json`. Unreadable or all-off counts as none. */
  async function disabledProviders(): Promise<string[]> {
    const list = (await readSettings()).disabledProviders;
    return Array.isArray(list)
      ? list.filter((entry): entry is string => typeof entry === "string")
      : [];
  }

  /** Whether workspaces without their own `utracode` flag take part. ON unless the host turned it off. */
  async function enabledByDefault(): Promise<boolean> {
    return (await readSettings()).enabledByDefault !== false;
  }

  /** The mode a Main's UtraCode button starts in. Flexible unless the host chose otherwise. */
  async function mainMode(): Promise<UtracodeMainMode> {
    return parseUtracodeMainMode((await readSettings()).mainMode) ?? "flexible";
  }

  return {
    resolveAgent,
    resolveGuide,
    listGuides,
    attachWorkflow,
    references,
    readReference,
    customScript,
    projectScript,
    listScripts,
    listCommands,
    listSkills,
    loadSkill,
    loadSkills,
    readSkillFile,
    listProjectAgentIds,
    projectRoot,
    disabledProviders,
    enabledByDefault,
    mainMode,
    hostRoot,
  };
}

function commandName(entry: ResolvedSlashCommand): string {
  return entry.status === "ok" ? entry.command.name : entry.name;
}

export type UtracodeLibrary = ReturnType<typeof createUtracodeLibrary>;
