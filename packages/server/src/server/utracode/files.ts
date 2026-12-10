import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { MAX_FILE_BYTES } from "./definitions.js";

const MAX_REFERENCE_DEPTH = 3;
const MAX_REFERENCE_FILES = 100;

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Reads a regular file below `root`. Symlinks (the file or any parent) and files over the cap
 * are rejected, since repo files come from a checkout the agent does not control.
 * Returns undefined when the file does not exist.
 */
export async function readContainedFile(
  root: string,
  ...segments: string[]
): Promise<string | undefined> {
  const target = path.join(root, ...segments);
  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  if (stats.isSymbolicLink()) throw new Error(`${target} is a symbolic link.`);
  if (!stats.isFile()) throw new Error(`${target} is not a regular file.`);
  if (stats.size > MAX_FILE_BYTES)
    throw new Error(`${target} is over ${MAX_FILE_BYTES / 1024} KiB.`);
  const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
  if (realTarget !== path.join(realRoot, ...segments)) {
    throw new Error(`${target} resolves outside ${root}.`);
  }
  return readFile(target, "utf8");
}

export async function listContainedFiles(root: string, ...segments: string[]): Promise<string[]> {
  const base = path.join(root, ...segments);
  const files: string[] = [];
  async function walk(directory: string, prefix: string, depth: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && depth < MAX_REFERENCE_DEPTH) {
        await walk(path.join(directory, entry.name), `${prefix}${entry.name}/`, depth + 1);
      } else if (entry.isFile()) {
        files.push(`${prefix}${entry.name}`);
      }
    }
  }
  await walk(base, "", 1);
  if (files.length > MAX_REFERENCE_FILES) {
    throw new Error(`More than ${MAX_REFERENCE_FILES} files in ${base}.`);
  }
  return files;
}

export async function listMarkdownNames(directory: string): Promise<string[]> {
  return listFileNames(directory, ".md");
}

/** Names (without the suffix) of the regular files in `directory` that end with `suffix`. */
export async function listFileNames(directory: string, suffix: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
      .map((entry) => entry.name.slice(0, -suffix.length))
      .sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** Names of the subdirectories of `directory`; symlinks are skipped. */
export async function listDirectoryNames(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}
