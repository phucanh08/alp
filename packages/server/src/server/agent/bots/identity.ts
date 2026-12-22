import { promises as fs } from "node:fs";
import path from "node:path";

import {
  BOT_MEMORY_FILE,
  applyBotProfileToMemory,
  parseBotMemory,
  type BotMemoryProfile,
} from "@alp/protocol/bot-identity";

import {
  PROJECT_MEMORY_RELATIVE_DIR,
  ProjectMemoryError,
  readProjectMemoryFile,
  writeProjectMemoryIndex,
  type ProjectMemoryLocation,
} from "../../project-memory/project-memory.js";

/**
 * A Bot's name and icon are the identity list at the top of its `MEMORY.md`, the same lines the
 * app and the Bot itself edit. Reading and writing them here keeps one copy.
 */

/** The Bot's directory as a project-memory location. Reads and writes only use the paths. */
function locationOf(directory: string): ProjectMemoryLocation {
  return {
    projectId: "",
    rootPath: directory,
    dir: path.join(directory, PROJECT_MEMORY_RELATIVE_DIR),
  };
}

async function readProjectIndex(directory: string): Promise<string | null> {
  try {
    return await readProjectMemoryFile(locationOf(directory), BOT_MEMORY_FILE);
  } catch (error) {
    // A missing index is "not written yet"; a symlink or an unreadable file is a real problem.
    if (error instanceof ProjectMemoryError && /does not exist/.test(error.message)) return null;
    throw error;
  }
}

/** The index of a Bot from before project memory: `MEMORY.md` in the directory root. */
async function readRootIndex(directory: string): Promise<string | null> {
  const file = path.join(directory, BOT_MEMORY_FILE);
  try {
    const stats = await fs.lstat(file);
    return stats.isFile() ? await fs.readFile(file, "utf8") : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The index the Bot uses now, or the old root one until the daemon has moved it. */
async function readIndex(directory: string): Promise<string | null> {
  return (await readProjectIndex(directory)) ?? (await readRootIndex(directory));
}

/** The Bot's identity from its memory; an empty profile when the file is missing. Never writes. */
export async function readBotIdentity(directory: string): Promise<BotMemoryProfile> {
  const text = await readIndex(directory);
  return text === null ? { name: null, icon: null, iconDecided: false } : parseBotMemory(text);
}

/**
 * Writes the identity into the project-memory index and keeps every other line. A Bot that still
 * has only the old root file starts from that file, as the app does, so nothing in it is lost.
 */
export async function writeBotIdentity(
  directory: string,
  profile: BotMemoryProfile,
): Promise<void> {
  const existing = await readIndex(directory);
  const content = applyBotProfileToMemory(existing === "" ? null : existing, profile, "project");
  await writeProjectMemoryIndex(locationOf(directory), content);
}
