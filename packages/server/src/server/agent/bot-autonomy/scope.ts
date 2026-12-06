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
 * resolved, so these three well-known aliases are folded on both sides of a remote comparison.
 * Folding is symmetric, so it relates two spellings of one directory and widens nothing else.
 */
export function foldWellKnownAliases(value: string): string {
  return value.replace(/^\/private(?=\/(tmp|var|etc)(\/|$))/, "");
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

/**
 * Resolves symlinks on the nearest existing ancestor and appends the rest, so a path that does not
 * exist yet (a worktree about to be created) still resolves through any symlinked parent.
 */
export async function resolveLocalPath(value: string): Promise<string> {
  const absolute = nodePath.resolve(value);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return missing.length > 0 ? nodePath.join(real, ...missing.toReversed()) : real;
    } catch (error) {
      const parent = nodePath.dirname(current);
      if (parent === current || (error as NodeJS.ErrnoException).code === "EACCES") {
        throw error;
      }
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
    root !== null &&
    candidate !== null &&
    isPathWithin(foldWellKnownAliases(root), foldWellKnownAliases(candidate))
  );
}
