/* eslint-disable preserve-caught-error, no-nested-ternary -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
// Ported from the UtraCode plugin: contained, symlink-refusing file IO for the run store.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const maxFileBytes = 128 * 1024;

function hasCode(error: unknown, ...codes: string[]) {
  return codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}

export function containedPath(root: string, ...segments: string[]) {
  const base = resolve(root);
  const path = resolve(base, ...segments);
  if (!path.startsWith(base + sep)) throw new Error("Path is outside the allowed directory.");
  return path;
}

async function realContained(root: string, path: string) {
  let realRoot: string;
  let real: string;
  try {
    realRoot = await realpath(root);
    real = await realpath(path);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return;
    throw error;
  }
  if (real !== join(realRoot, relative(resolve(root), path))) {
    throw new Error("Symbolic links are not allowed in the UtraCode data directory.");
  }
  return real;
}

export async function readContained(root: string, segments: string[], limit = maxFileBytes) {
  const real = await realContained(root, containedPath(root, ...segments));
  if (!real) return;
  let file;
  try {
    file = await open(
      real,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Only regular files can be read.");
    if (stat.size > limit) throw new Error(`File is over ${limit / 1024} KiB.`);
    let buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset <= limit) {
      if (offset === buffer.length) {
        const larger = Buffer.alloc(Math.min(limit + 1, Math.max(4096, offset * 2)));
        buffer.copy(larger);
        buffer = larger;
      }
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) return buffer.toString("utf8", 0, offset);
      offset += bytesRead;
    }
    throw new Error(`File is over ${limit / 1024} KiB.`);
  } finally {
    await file.close();
  }
}

async function ensureParent(root: string, path: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  let directory = await realpath(root);
  for (const segment of relative(resolve(root), dirname(path)).split(sep).filter(Boolean)) {
    directory = join(directory, segment);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      if (!(await lstat(directory)).isDirectory()) {
        throw new Error("Symbolic links are not allowed in the UtraCode data directory.");
      }
    }
  }
  return directory;
}

export async function appendContained(
  root: string,
  segments: string[],
  content: string,
  limit = maxFileBytes,
  totalLimit = Infinity,
) {
  if (Buffer.byteLength(content) > limit) throw new Error(`Content is over ${limit / 1024} KiB.`);
  const path = containedPath(root, ...segments);
  const directory = await ensureParent(root, path);
  const file = await open(
    join(directory, basename(path)),
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Only regular files can be written.");
    if (stat.size + Buffer.byteLength(content) > totalLimit)
      throw new Error(`File is over ${totalLimit / 1024} KiB.`);
    await file.appendFile(content);
  } finally {
    await file.close();
  }
}

export async function writeContained(
  root: string,
  segments: string[],
  content: string,
  overwrite: boolean,
  limit = maxFileBytes,
) {
  if (Buffer.byteLength(content) > limit) {
    throw new Error(`Content is over ${limit / 1024} KiB.`);
  }
  const path = containedPath(root, ...segments);
  const directory = await ensureParent(root, path);
  const target = join(directory, basename(path));
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    if (overwrite) {
      await rename(temporary, target);
    } else {
      await link(temporary, target);
      await unlink(temporary);
    }
  } catch (error) {
    await rm(temporary, { force: true });
    if (hasCode(error, "EEXIST")) throw new Error("A custom entry with this ID already exists.");
    throw error;
  }
}

export async function removeContained(root: string, segments: string[], removeDirectory = false) {
  const path = containedPath(root, ...segments);
  const directory = await realContained(root, dirname(path));
  if (!directory) return false;
  try {
    await unlink(join(directory, basename(path)));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  }
  if (removeDirectory) {
    await rmdir(directory).catch((error) => {
      if (!hasCode(error, "ENOTEMPTY", "EEXIST", "ENOENT")) throw error;
    });
  }
  return true;
}
