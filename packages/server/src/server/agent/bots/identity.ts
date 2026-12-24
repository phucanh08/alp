import { promises as fs } from "node:fs";
import path from "node:path";

import {
  BOT_MEMORY_FILE,
  applyBotProfileToMemory,
  parseBotMemory,
  type BotMemoryProfile,
} from "@alp/protocol/bot-identity";

import { writeFileAtomic } from "../../atomic-file.js";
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

const MAX_WRITE_ATTEMPTS = 3;

async function modifiedAt(file: string): Promise<number | null> {
  try {
    return (await fs.stat(file)).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Writes the identity into the Bot's index and keeps every other line. The index is written where
 * it already is: the project-memory file, else the old root `MEMORY.md` of a Bot whose app has not
 * moved it, else a new project-memory file. The file is read again just before the write and the
 * edit starts over when the Bot or the app saved a note in between, so no note is lost.
 */
export async function writeBotIdentity(
  directory: string,
  profile: BotMemoryProfile,
): Promise<void> {
  const projectFile = path.join(locationOf(directory).dir, BOT_MEMORY_FILE);
  const rootFile = path.join(directory, BOT_MEMORY_FILE);
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const stamps = await Promise.all([modifiedAt(projectFile), modifiedAt(rootFile)]);
    const projectText = await readProjectIndex(directory);
    const rootText = projectText === null ? await readRootIndex(directory) : null;
    const target = projectText === null && rootText !== null ? rootFile : projectFile;
    const existing = projectText ?? rootText;
    const layout = target === rootFile ? "root" : "project";
    const content = applyBotProfileToMemory(existing === "" ? null : existing, profile, layout);
    const after = await Promise.all([modifiedAt(projectFile), modifiedAt(rootFile)]);
    if (after[0] !== stamps[0] || after[1] !== stamps[1]) continue;
    if (layout === "root") await writeFileAtomic(rootFile, content);
    else await writeProjectMemoryIndex(locationOf(directory), content);
    return;
  }
  throw new Error("The Bot's memory kept changing while its name was saved; try again");
}
