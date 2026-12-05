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
  listFileNames,
  listMarkdownNames,
  readContainedFile,
} from "./files.js";
import { bundledWorkflowScripts } from "./bundled.gen.js";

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
  /** The workflow came from the host or bundled library, so a missing lead agent is an error. */
  fromLibrary: boolean;
}

export interface GuideSummary {
  id: string;
  description: string;
  source: LibrarySource;
  error?: string;
}

const REPO_DIRECTORY = ".utracode";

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
      ["agents", "workflows", "settings.json"].map((name) => exists(path.join(native, name))),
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
  return new Error(`Invalid ${source} ${name}: ${reason}`);
}

export function createUtracodeLibrary(input: { alpHome: string }) {
  const layerRoot = async (source: "repo" | "host", cwd: string) =>
    source === "repo" ? path.join(cwd, REPO_DIRECTORY) : resolveHostRoot(input.alpHome);

  async function resolveAgent(id: string, cwd: string): Promise<ResolvedAgent | undefined> {
    assertSlug(id, "Agent ID");
    for (const source of ["repo", "host"] as const) {
      let text: string | undefined;
      try {
        text = await readContainedFile(await layerRoot(source, cwd), "agents", id, "AGENT.md");
        if (text === undefined) continue;
        const definition = parseAgentSource(id, text);
        // A checkout can ship agents, so it cannot grant itself unattended permissions.
        if (source === "repo" && definition.mode === "bypass") {
          throw new DefinitionError("Repo agents cannot use mode bypass.");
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
      return await readContainedFile(await layerRoot(source, cwd), "workflows", `${id}.md`);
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
      [
        "host",
        await listMarkdownNames(path.join(await resolveHostRoot(input.alpHome), "workflows")),
      ],
      ["repo", await listMarkdownNames(path.join(cwd, REPO_DIRECTORY, "workflows"))],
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
        return {
          prompt: `\n\n## Workflow\n\nRead and apply \`${REPO_DIRECTORY}/workflows/${slug}.md\` before you start.`,
          agentId: found.guide.agent,
          team: found.guide.team,
          fromLibrary: false,
        };
      }
      return {
        prompt: `\n\n## Workflow utracode:${slug}\n\n${guideBody(found.guide.content).trim()}`,
        agentId: found.guide.agent,
        team: found.guide.team,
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
      return { prompt, agentId: guide.agent, team: guide.team, fromLibrary: false };
    } catch {
      return { prompt, fromLibrary: false };
    }
  }

  async function references(
    id: string,
    cwd: string,
  ): Promise<{ source: LibrarySource; files: string[] } | undefined> {
    assertSlug(id, "Agent ID");
    for (const source of ["repo", "host"] as const) {
      const files = await listContainedFiles(
        await layerRoot(source, cwd),
        "agents",
        id,
        "references",
      );
      if (files.length) return { source, files };
    }
    const bundled = bundledAgentReferences[id];
    return bundled ? { source: "bundled", files: Object.keys(bundled).sort() } : undefined;
  }

  async function readReference(id: string, file: string, cwd: string): Promise<string | undefined> {
    const found = await references(id, cwd);
    if (!found || !found.files.includes(file)) return undefined;
    if (found.source === "bundled") return bundledAgentReferences[id]?.[file];
    return readContainedFile(
      await layerRoot(found.source, cwd),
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
      return await readContainedFile(await layerRoot("host", ""), "workflows", `${id}.workflow.js`);
    } catch (error) {
      throw layerError("host", `script ${id}`, error);
    }
  }

  async function listScripts(cwd: string): Promise<{ id: string; source: LibrarySource }[]> {
    const byId = new Map<string, LibrarySource>();
    for (const id of Object.keys(bundledWorkflowScripts)) byId.set(id, "bundled");
    const layers: [LibrarySource, string][] = [
      ["host", path.join(await layerRoot("host", cwd), "workflows")],
      ["repo", path.join(cwd, REPO_DIRECTORY, "workflows")],
    ];
    for (const [source, directory] of layers) {
      for (const name of await listFileNames(directory, ".workflow.js")) {
        if (SLUG_PATTERN.test(name)) byId.set(name, source);
      }
    }
    return [...byId]
      .map(([id, source]) => ({ id, source }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The host `settings.json`; unreadable or malformed counts as empty. */
  async function readSettings(): Promise<{
    disabledProviders?: unknown;
    enabledByDefault?: unknown;
  }> {
    try {
      const text = await readContainedFile(await resolveHostRoot(input.alpHome), "settings.json");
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

  return {
    resolveAgent,
    resolveGuide,
    listGuides,
    attachWorkflow,
    references,
    readReference,
    customScript,
    listScripts,
    disabledProviders,
    enabledByDefault,
    hostRoot: () => resolveHostRoot(input.alpHome),
  };
}

export type UtracodeLibrary = ReturnType<typeof createUtracodeLibrary>;
