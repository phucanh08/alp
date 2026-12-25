import { promises as fs } from "node:fs";
import nodePath from "node:path";

/**
 * Directory scoping for autonomy grants. A candidate is in scope only when it is the granted
 * directory or sits below it on a whole path segment, so `/tmp/demo2` is never inside `/tmp/demo`.
 */

function stripTrailingSeparators(value: string): string {
  if (value.length > 1) {
    const stripped = value.replace(/[\\/]+$/, "");
    return stripped.length > 0 ? stripped : value.slice(0, 1);
  }
  return value;
}

function looksWindows(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

/**
 * Lexical normalisation for a path on a host we cannot touch. Returns null for anything that is
 * not absolute or that contains a `..` segment (the caller cannot prove where it lands).
 */
export function normalizeRemotePath(value: string): string | null {
  if (value.includes("\0")) return null;
  const windows = looksWindows(value);
  const absolute = windows || value.startsWith("/");
  if (!absolute) return null;
  const segments = value.split(windows ? /[\\/]+/ : /\/+/);
  if (segments.includes("..")) return null;
  const kept = segments.filter((segment) => segment !== "." && segment !== "");
  if (windows) {
    const [drive, ...rest] = kept;
    return [drive!.toUpperCase(), ...rest].join("\\");
  }
  return `/${kept.join("/")}`;
}

/**
 * macOS keeps /tmp, /var and /etc as symlinks into /private. A host that is not ours cannot be
 * resolved, so the one direction the user's own grant vouches for is folded: when the granted
 * directory is spelled /private/tmp/..., a candidate spelled /tmp/... is read as /private/tmp/....
 * A grant spelled /tmp/... never admits /private/tmp/..., and a host whose grant is not under
 * /private gets no folding at all.
 */
export function foldCandidateAlias(grantDirectory: string, candidate: string): string {
  if (!/^\/private\/(tmp|var|etc)(\/|$)/.test(grantDirectory)) return candidate;
  return /^\/(tmp|var|etc)(\/|$)/.test(candidate) ? `/private${candidate}` : candidate;
}

export function isPathWithin(root: string, candidate: string): boolean {
  const windows = looksWindows(root) || looksWindows(candidate);
  const normalize = (value: string) => {
    const unified = windows ? value.replace(/\//g, "\\").toLowerCase() : value;
    return stripTrailingSeparators(unified);
  };
  const base = normalize(root);
  const target = normalize(candidate);
  if (target === base) return true;
  const separator = windows ? "\\" : "/";
  const prefix = base.endsWith(separator) ? base : `${base}${separator}`;
  return target.startsWith(prefix);
}

/** The parts of `node:path` the project check uses; tests pass `path.win32` or `path.posix`. */
export type ProjectPathApi = Pick<typeof nodePath, "resolve" | "parse">;

/**
 * True when `directory` on this host is too broad to be a project: a filesystem root (`/`, a drive
 * root such as `D:\`, a UNC share root), the home directory or one of its parents. Bot profiles
 * and autonomy grants both refuse such a directory. A drive root is not a parent of a home on
 * another drive, so the root test cannot be left to the home test.
 */
export function isTooBroadForProject(
  directory: string,
  home: string,
  pathApi: ProjectPathApi = nodePath,
): boolean {
  const resolved = pathApi.resolve(directory);
  if (pathApi.parse(resolved).root === resolved) return true;
  return isPathWithin(resolved, pathApi.resolve(home));
}

/**
 * The same test for a path on a host this daemon cannot touch, already passed through
 * `normalizeRemotePath`: a root (`/`, `C:`), a home directory or its parent (`/home/u`, `/Users/u`,
 * `/root`, `C:\\Users\\u`). It is lexical, so it knows only the usual home locations.
 */
export function isTooBroadRemoteDirectory(normalized: string): boolean {
  return (
    /^(\/|[A-Za-z]:\\?)$/.test(normalized) ||
    /^\/(home|Users|root)(\/[^/]+)?$/.test(normalized) ||
    /^[A-Za-z]:\\Users(\\[^\\]+)?$/i.test(normalized)
  );
}

/**
 * True when a stored grant names a directory no grant may name. Creation refuses these, but an
 * older daemon did not, and the file is never rewritten behind the user's back: such a grant stays
 * listed and revocable and grants nothing. Fails closed when the directory cannot be resolved.
 */
export async function isGrantTooBroad(input: {
  local: boolean;
  directory: string;
  home: string;
}): Promise<boolean> {
  if (!input.local) {
    const normalized = normalizeRemotePath(input.directory);
    return normalized === null || isTooBroadRemoteDirectory(normalized);
  }
  try {
    return isTooBroadForProject(await resolveLocalPath(input.directory), input.home);
  } catch {
    return true;
  }
}

/**
 * Resolves symlinks on the nearest existing ancestor and appends the rest, so a path that does not
 * exist yet (a worktree about to be created) still resolves through any symlinked parent.
 */
/** Walks a link target one segment at a time so `..` applies to the real directory, as in the kernel. */
async function followLinkTarget(directory: string, link: string): Promise<string> {
  let cursor = nodePath.isAbsolute(link) ? nodePath.parse(link).root : await fs.realpath(directory);
  for (const segment of link.split(nodePath.sep === "\\" ? /[\\/]+/ : /\/+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      cursor = nodePath.dirname(cursor);
      continue;
    }
    const next = nodePath.join(cursor, segment);
    cursor = await fs.realpath(next).catch(() => next);
  }
  return cursor;
}

export async function resolveLocalPath(value: string): Promise<string> {
  const missing: string[] = [];
  let current = nodePath.resolve(value);
  let hops = 0;
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return missing.length > 0 ? nodePath.join(real, ...missing.toReversed()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EACCES") throw error;
      // A dangling symlink is not a missing name: a write through it creates its target.
      const link = await fs.readlink(current).catch(() => null);
      if (link !== null) {
        hops += 1;
        if (hops > 40) throw error;
        // The kernel follows each link component before it applies a following `..`.
        const target = await followLinkTarget(nodePath.dirname(current), link).catch(() => null);
        if (target === null) throw error;
        current = target;
        continue;
      }
      const parent = nodePath.dirname(current);
      if (parent === current) throw error;
      missing.push(nodePath.basename(current));
      current = parent;
    }
  }
}

export interface PathScopeInput {
  /** True when the grant's host is the daemon evaluating the call. */
  local: boolean;
  grantDirectory: string;
  candidate: string;
}

export async function isCandidateInGrant(input: PathScopeInput): Promise<boolean> {
  if (input.local) {
    // The tool resolves a relative or `~` path against the Bot's cwd and home, this process does
    // not, so only an absolute path can be judged here.
    if (!nodePath.isAbsolute(input.candidate)) return false;
    try {
      return isPathWithin(
        await resolveLocalPath(input.grantDirectory),
        await resolveLocalPath(input.candidate),
      );
    } catch {
      return false;
    }
  }
  const root = normalizeRemotePath(input.grantDirectory);
  const candidate = normalizeRemotePath(input.candidate);
  return (
    root !== null && candidate !== null && isPathWithin(root, foldCandidateAlias(root, candidate))
  );
}
