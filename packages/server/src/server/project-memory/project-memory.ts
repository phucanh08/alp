import { promises as fs } from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { writeFileAtomic } from "../atomic-file.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import { resolveTier } from "../utracode/opt-in.js";

/** Project memory lives in the project's own checkout, next to `alp.json`. */
export const PROJECT_MEMORY_RELATIVE_DIR = path.join(".alp", "memory");
export const PROJECT_MEMORY_INDEX = "MEMORY.md";

// The index rides in every launch prompt, so it is capped like Claude Code's own MEMORY.md.
const INDEX_LINE_LIMIT = 200;
const INDEX_BYTE_LIMIT = 25 * 1024;
export const PROJECT_MEMORY_FILE_BYTE_LIMIT = 64 * 1024;
const FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
// The topic list in the launch prompt carries each topic's metadata, never its content.
const PROMPT_TOPIC_LIMIT = 60;
const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

export class ProjectMemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectMemoryError";
  }
}

export interface ProjectMemoryLocation {
  projectId: string;
  rootPath: string;
  dir: string;
}

export interface ProjectMemoryIndex {
  content: string;
  truncated: boolean;
}

const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value), "must be a single line");

/** The YAML header every topic file starts with. */
export const ProjectMemoryTopicMetadataSchema = z.object({
  name: singleLine(120),
  description: singleLine(300),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ProjectMemoryTopicMetadata = z.infer<typeof ProjectMemoryTopicMetadataSchema>;

/** A topic file as listed: its metadata, or why its header could not be read. */
export type ProjectMemoryTopicEntry =
  | ({ file: string; status: "ok" } & ProjectMemoryTopicMetadata)
  | { file: string; status: "invalid"; problem: string };

export interface ProjectMemorySnapshot {
  index: ProjectMemoryIndex | null;
  topics: ProjectMemoryTopicEntry[];
}

export type ProjectMemoryTopicDocument =
  | { status: "ok"; meta: ProjectMemoryTopicMetadata; body: string }
  | { status: "invalid"; problem: string; body: string };

/**
 * The memory of the project a workspace belongs to, or null when there is none or it is off. Worktree
 * workspaces resolve to the project's root checkout, so every workspace of a project shares one
 * memory. Memory follows UtraCode's opt-in (`resolveTier`): on unless the workspace or the host
 * default turned UtraCode off, so one switch covers both.
 */
export async function resolveProjectMemoryLocation(input: {
  workspaceId: string;
  labels: Readonly<Record<string, string>> | undefined;
  enabledByDefault: boolean;
  workspaces: Pick<WorkspaceRegistry, "get">;
  projects: Pick<ProjectRegistry, "get">;
  /** The Bot's memory is its only memory, so the UtraCode switch does not turn it off. */
  alwaysOn?: boolean;
}): Promise<ProjectMemoryLocation | null> {
  const workspace = await input.workspaces.get(input.workspaceId);
  if (!workspace?.projectId) return null;
  const tier = resolveTier({
    labels: input.labels,
    workspaceMetadata: workspace.metadata,
    enabledByDefault: input.enabledByDefault,
  });
  if (tier.kind === "off" && !input.alwaysOn) return null;
  const project = await input.projects.get(workspace.projectId);
  if (!project) return null;
  return {
    projectId: project.projectId,
    rootPath: project.rootPath,
    dir: path.join(project.rootPath, PROJECT_MEMORY_RELATIVE_DIR),
  };
}

export function assertProjectMemoryFileName(file: string): void {
  if (!FILE_NAME_PATTERN.test(file)) {
    throw new ProjectMemoryError(
      `Invalid memory file name "${file}". Use a plain Markdown file name such as "decisions.md", with no folders.`,
    );
  }
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "metadata"} ${issue.message}`)
    .join("; ");
}

/** Splits a topic file into its YAML metadata and its body. */
export function parseProjectMemoryTopic(text: string): ProjectMemoryTopicDocument {
  const match = FRONTMATTER.exec(text);
  if (!match) {
    return {
      status: "invalid",
      problem: "missing the --- metadata header (name, description, optional metadata)",
      body: text,
    };
  }
  const [, header = "", body = ""] = match;
  let raw: unknown;
  try {
    raw = parseYaml(header);
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return { status: "invalid", problem: `metadata header is not valid YAML: ${message}`, body };
  }
  const parsed = ProjectMemoryTopicMetadataSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return { status: "invalid", problem: describeIssues(parsed.error), body };
  }
  return { status: "ok", meta: parsed.data, body };
}

/** The file text for a topic: a YAML header with name, description and optional metadata, then the body. */
export function formatProjectMemoryTopic(meta: ProjectMemoryTopicMetadata, body: string): string {
  const header: Record<string, unknown> = { name: meta.name, description: meta.description };
  if (meta.metadata && Object.keys(meta.metadata).length > 0) header.metadata = meta.metadata;
  const trimmedBody = body.replace(/^\s*\n/, "");
  return `---\n${stringifyYaml(header).trimEnd()}\n---\n\n${trimmedBody}${trimmedBody.endsWith("\n") ? "" : "\n"}`;
}

async function lstatOrNull(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A checkout must not be able to point memory reads or writes outside itself through a symlink. */
async function assertNoSymlinks(location: ProjectMemoryLocation, file?: string): Promise<void> {
  const candidates = [path.join(location.rootPath, ".alp"), location.dir];
  if (file) candidates.push(path.join(location.dir, file));
  for (const candidate of candidates) {
    const stats = await lstatOrNull(candidate);
    if (stats?.isSymbolicLink()) {
      throw new ProjectMemoryError(
        `Refusing to use project memory through a symlink: ${candidate}`,
      );
    }
  }
}

export function truncateProjectMemoryIndex(content: string): ProjectMemoryIndex {
  const lines = content.split("\n");
  let kept =
    lines.length > INDEX_LINE_LIMIT ? lines.slice(0, INDEX_LINE_LIMIT).join("\n") : content;
  let truncated = lines.length > INDEX_LINE_LIMIT;
  if (Buffer.byteLength(kept, "utf8") > INDEX_BYTE_LIMIT) {
    kept = Buffer.from(kept, "utf8").subarray(0, INDEX_BYTE_LIMIT).toString("utf8");
    // A cut inside a multi-byte character decodes to U+FFFD; drop it.
    kept = kept.replace(/�+$/, "");
    truncated = true;
  }
  return { content: kept, truncated };
}

/** The index and every topic's metadata. Topic bodies are not returned. */
export async function readProjectMemorySnapshot(
  location: ProjectMemoryLocation,
): Promise<ProjectMemorySnapshot> {
  await assertNoSymlinks(location);
  let entries: string[];
  try {
    entries = await fs.readdir(location.dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { index: null, topics: [] };
    throw error;
  }
  const files = entries.filter((entry) => FILE_NAME_PATTERN.test(entry)).sort();
  let index: ProjectMemoryIndex | null = null;
  const topics: ProjectMemoryTopicEntry[] = [];
  for (const file of files) {
    const text = await readProjectMemoryFile(location, file);
    if (file === PROJECT_MEMORY_INDEX) {
      index = truncateProjectMemoryIndex(text);
      continue;
    }
    const topic = parseProjectMemoryTopic(text);
    topics.push(
      topic.status === "ok"
        ? { file, status: "ok", ...topic.meta }
        : { file, status: "invalid", problem: topic.problem },
    );
  }
  return { index, topics };
}

export async function readProjectMemoryFile(
  location: ProjectMemoryLocation,
  file: string,
): Promise<string> {
  assertProjectMemoryFileName(file);
  await assertNoSymlinks(location, file);
  try {
    return await fs.readFile(path.join(location.dir, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ProjectMemoryError(`Memory file "${file}" does not exist.`);
    }
    throw error;
  }
}

async function writeMemoryText(
  location: ProjectMemoryLocation,
  file: string,
  text: string,
): Promise<void> {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > PROJECT_MEMORY_FILE_BYTE_LIMIT) {
    throw new ProjectMemoryError(
      `Memory file "${file}" is ${bytes} bytes; the limit is ${PROJECT_MEMORY_FILE_BYTE_LIMIT}. Split it into topic files.`,
    );
  }
  await assertNoSymlinks(location, file);
  await ensureMemoryGitignore(location);
  await writeFileAtomic(path.join(location.dir, file), text);
}

export async function writeProjectMemoryIndex(
  location: ProjectMemoryLocation,
  content: string,
): Promise<void> {
  await writeMemoryText(location, PROJECT_MEMORY_INDEX, content);
}

/** Writes a topic file with its metadata header. `MEMORY.md` is written with writeProjectMemoryIndex. */
export async function writeProjectMemoryTopic(
  location: ProjectMemoryLocation,
  file: string,
  input: { meta: unknown; body: string },
): Promise<ProjectMemoryTopicMetadata> {
  assertProjectMemoryFileName(file);
  if (file === PROJECT_MEMORY_INDEX) {
    throw new ProjectMemoryError(`${PROJECT_MEMORY_INDEX} is the index, not a topic file.`);
  }
  const parsed = ProjectMemoryTopicMetadataSchema.safeParse(input.meta);
  if (!parsed.success) {
    throw new ProjectMemoryError(
      `Topic file "${file}" needs a name and a description: ${describeIssues(parsed.error)}.`,
    );
  }
  await writeMemoryText(location, file, formatProjectMemoryTopic(parsed.data, input.body));
  return parsed.data;
}

/**
 * Memory stays on this machine: a `*` .gitignore inside the folder keeps git from tracking it,
 * itself included, without touching the repository's own .gitignore.
 */
async function ensureMemoryGitignore(location: ProjectMemoryLocation): Promise<void> {
  const gitignore = path.join(location.dir, ".gitignore");
  const stats = await lstatOrNull(gitignore);
  if (stats?.isSymbolicLink()) {
    throw new ProjectMemoryError(`Refusing to use project memory through a symlink: ${gitignore}`);
  }
  if (!stats) await writeFileAtomic(gitignore, "*\n");
}

export async function deleteProjectMemoryFile(
  location: ProjectMemoryLocation,
  file: string,
): Promise<void> {
  assertProjectMemoryFileName(file);
  if (file === PROJECT_MEMORY_INDEX) {
    throw new ProjectMemoryError(
      `${PROJECT_MEMORY_INDEX} is the memory index and cannot be deleted; rewrite it instead.`,
    );
  }
  await assertNoSymlinks(location, file);
  try {
    await fs.unlink(path.join(location.dir, file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ProjectMemoryError(`Memory file "${file}" does not exist.`);
    }
    throw error;
  }
}

const MEMORY_GUIDE = [
  "Save to project memory when the user asks you to remember or forget something, when they correct how you work, and when a decision, requirement or pitfall will matter to later sessions. Do not save what the code, git history or CLAUDE.md/AGENTS.md already records, and never save secrets.",
  `Keep ${PROJECT_MEMORY_INDEX} as a short index: one line per topic file, "- [Title](file.md): one-line summary". Put details in topic files. Update or delete a file that turns out wrong instead of adding a contradicting one.`,
  "Every topic file starts with a metadata header: name, a one-line description specific enough to judge relevance from, and an optional metadata map (for example type: rule, decision, pitfall or reference). Pass them as the name, description and metadata fields of write_project_memory; the content field is only the body.",
  "Read topic metadata first: the topics below and list_project_memory give each file's name and description without its body. Call read_project_memory only for the topics whose description matters to your task.",
  "Use the Alp tools list_project_memory, read_project_memory, write_project_memory and delete_project_memory. They write to the project root even when you run in a worktree; do not edit these files with your own file tools.",
].join("\n");

function describeTopic(topic: ProjectMemoryTopicEntry): string {
  if (topic.status === "invalid") {
    return `- ${topic.file}: (metadata header unreadable: ${topic.problem}; rewrite it with write_project_memory)`;
  }
  const extra = topic.metadata ? ` ${JSON.stringify(topic.metadata)}` : "";
  return `- ${topic.file} | ${topic.name}: ${topic.description}${extra}`;
}

/** The text appended to the system prompt of every interactive agent in the project. */
export function buildProjectMemoryPrompt(
  location: ProjectMemoryLocation,
  snapshot: ProjectMemorySnapshot,
): string {
  const header = `# Project memory\n\nThis project keeps a shared memory in ${location.dir}. Every agent in the project starts with its index and each topic file's metadata below; topic bodies are read on demand.`;
  let body: string;
  if (snapshot.index) {
    body = `## ${PROJECT_MEMORY_INDEX}\n\n${snapshot.index.content.trim() || "(empty)"}`;
    if (snapshot.index.truncated) {
      body += `\n\n(${PROJECT_MEMORY_INDEX} was cut to ${INDEX_LINE_LIMIT} lines / ${INDEX_BYTE_LIMIT / 1024} KB. Move detail into topic files.)`;
    }
  } else if (snapshot.topics.length === 0) {
    body = `The memory is empty. Create ${PROJECT_MEMORY_INDEX} when you first save something.`;
  } else {
    body = `${PROJECT_MEMORY_INDEX} is missing. Recreate it from the topics below.`;
  }
  if (snapshot.topics.length > 0) {
    const shown = snapshot.topics.slice(0, PROMPT_TOPIC_LIMIT).map(describeTopic);
    const more = snapshot.topics.length - shown.length;
    body += `\n\n## Topic files (metadata only)\n\n${shown.join("\n")}`;
    if (more > 0) body += `\n- …and ${more} more; call list_project_memory.`;
  }
  return `${header}\n\n${body}\n\n## How to use it\n\n${MEMORY_GUIDE}`;
}
