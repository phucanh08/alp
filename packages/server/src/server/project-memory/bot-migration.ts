import { promises as fs } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import {
  PROJECT_MEMORY_INDEX,
  parseProjectMemoryTopic,
  writeProjectMemoryIndex,
  writeProjectMemoryTopic,
  type ProjectMemoryLocation,
} from "./project-memory.js";

// COMPAT(botProjectMemory): added in v0.20.0, remove with the legacy Bot memory layout at the
// next stable release. Before it, the Bot kept `MEMORY.md` and `projects/<name>.md` in the root of
// its directory; they now live in `.alp/memory` like any project's memory.
const LEGACY_INDEX = "MEMORY.md";
const LEGACY_PROJECTS = "projects";
/** Hidden, so the memory listing never shows it. Its presence means the move already ran. */
const MIGRATED_MARKER = ".migrated-from-bot-root";
const PROJECT_TOPIC_PREFIX = "project-";

export interface BotMemoryMigration {
  migrated: boolean;
  topics: string[];
}

async function readRegularFile(target: string): Promise<string | null> {
  try {
    const stats = await fs.lstat(target);
    if (!stats.isFile()) return null;
    return await fs.readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function listLegacyProjects(root: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(path.join(root, LEGACY_PROJECTS), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/** `projects/My App.md` becomes `project-my-app.md`. */
export function legacyProjectTopicFile(fileName: string): string {
  const stem = fileName
    .replace(/\.md$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "");
  return `${PROJECT_TOPIC_PREFIX}${stem || "unnamed"}.md`;
}

function firstLine(body: string): string | null {
  const line = body
    .split("\n")
    .map((entry) => entry.replace(/^#+\s*/, "").trim())
    .find((entry) => entry.length > 0 && !entry.startsWith("<!--"));
  return line ? line.slice(0, 200) : null;
}

/**
 * Moves the Bot's old memory into its project memory once: `MEMORY.md` becomes the index (unless
 * the app already wrote one) and each `projects/<name>.md` a `project-<name>.md` topic, listed in
 * the index. The old files stay where they were, so nothing is lost if the move is wrong.
 */
export async function migrateLegacyBotMemory(
  location: ProjectMemoryLocation,
): Promise<BotMemoryMigration> {
  const marker = path.join(location.dir, MIGRATED_MARKER);
  if (await readRegularFile(marker).catch(() => null)) return { migrated: false, topics: [] };
  const legacyIndex = await readRegularFile(path.join(location.rootPath, LEGACY_INDEX));
  const projects = await listLegacyProjects(location.rootPath);
  if (legacyIndex === null && projects.length === 0) return { migrated: false, topics: [] };

  let index = await readRegularFile(path.join(location.dir, PROJECT_MEMORY_INDEX));
  if (index === null) index = legacyIndex ?? "# Bot memory\n";

  const topics: string[] = [];
  const lines: string[] = [];
  for (const name of projects) {
    const file = legacyProjectTopicFile(name);
    if (await readRegularFile(path.join(location.dir, file))) continue;
    const text = await readRegularFile(path.join(location.rootPath, LEGACY_PROJECTS, name));
    if (text === null) continue;
    const parsed = parseProjectMemoryTopic(text);
    const project = name.replace(/\.md$/i, "");
    const meta =
      parsed.status === "ok"
        ? parsed.meta
        : {
            name: `Project ${project}`,
            description: firstLine(parsed.body) ?? `Notes about the ${project} project`,
            metadata: { type: "project" },
          };
    await writeProjectMemoryTopic(location, file, { meta, body: parsed.body });
    topics.push(file);
    lines.push(`- [${meta.name}](${file}): ${meta.description}`);
  }
  if (lines.length > 0) {
    index = `${index.trimEnd()}\n\n## Project notes\n\n${lines.join("\n")}\n`;
  }
  await writeProjectMemoryIndex(location, index);
  await writeFileAtomic(
    marker,
    `Moved from ${location.rootPath}/${LEGACY_INDEX} and ${LEGACY_PROJECTS}/ on ${new Date().toISOString()}.\n`,
  );
  return { migrated: true, topics };
}
