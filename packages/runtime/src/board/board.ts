import path from 'node:path';
import { realpathSync } from 'node:fs';
import type { InputLimits } from '../_shared/input-limits.ts';

/**
 * The project board (plans/reference/ALPD.md §18): one group channel per project that every
 * agent working on it shares, across trees. Agents pin claims (paths they are changing),
 * decisions (the approach everyone follows) and findings (what others need to know), so
 * agents working independently neither edit each other's files nor pursue different ideas.
 * These helpers stay pure; storage and delivery live in the runtime.
 */

export const PIN_KINDS = ['claim', 'decision', 'finding'] as const;
import type { PinKind, Pin } from '@anhlp/alp-protocol/dto';
export type { PinKind, Pin } from '@anhlp/alp-protocol/dto';


export const PIN_BODY_CHARS = 2000;
export const PIN_PATHS = 50;
/** One claimed path; macOS's PATH_MAX. Each segment of a path is one more realpath call. */
export const PIN_PATH_CHARS = 1024;
/** alp_pin's paths and alp_board's kinds, checked before any schema walks them. */
export const PIN_PATHS_INPUT: InputLimits = { bytes: PIN_PATHS * (3 * PIN_PATH_CHARS + 3), items: PIN_PATHS, depth: 1, string: PIN_PATH_CHARS };
/** A ref is a path with an optional `:line` or `:start-end`; the suffix adds at most this much. */
export const PIN_REF_CHARS = PIN_PATH_CHARS + 24;
export const PIN_REFS_INPUT: InputLimits = { bytes: PIN_PATHS * (3 * PIN_REF_CHARS + 3), items: PIN_PATHS, depth: 1, string: PIN_REF_CHARS };
/** A commit id, abbreviated (at least 7 hex digits) or full (SHA-1 or SHA-256). */
export const PIN_REV = /^[0-9a-f]{7,64}$/;
export const BOARD_KINDS_INPUT: InputLimits = { bytes: 64, items: PIN_KINDS.length, depth: 1, string: 16 };
/** Decisions and findings kept per project; live claims are always kept. */
export const BOARD_KEEP = 200;
const DIGEST_CHARS = 3000;

/** Resolve symlinked parents even for a file an assignment has not created yet. */
function canonicalPath(file: string): string {
  try { return realpathSync(file); } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(canonicalPath(parent), path.basename(file));
  }
}
const containsPath = (outer: string, inner: string) => {
  const relative = path.relative(outer, inner);
  return !relative || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** Normalized project-relative paths, or absolute paths in a declared external write root. */
export function normalizePaths(paths: unknown, project: string, roots: string[] = [project]): string[] | string {
  if (!Array.isArray(paths) || !paths.length || paths.length > PIN_PATHS) return `paths must list 1 to ${PIN_PATHS} files or directories`;
  const normalized: string[] = [];
  for (const entry of paths) {
    if (typeof entry !== 'string' || !entry.trim()) return 'paths must be nonempty strings';
    if (entry.length > PIN_PATH_CHARS) return `paths must be at most ${PIN_PATH_CHARS} characters each`;
    const absolute = canonicalPath(path.resolve(project, entry.trim()));
    if (!roots.some(root => containsPath(canonicalPath(root), absolute))) return `${entry} is outside the project or declared write root`;
    const relative = path.relative(canonicalPath(project), absolute).split(path.sep).join('/');
    normalized.push(relative === '' ? '.' : relative === '..' || relative.startsWith('../') || path.isAbsolute(relative) ? absolute.split(path.sep).join('/') : relative);
  }
  return [...new Set(normalized)];
}

const LINES = /:(\d+)(?:-(\d+))?$/;

/** The file or directory a ref names, without its line suffix. */
export const refPath = (ref: string) => ref.replace(LINES, '');

/** Normalized refs (`path`, `path:line` or `path:start-end`), whose paths normalizePaths accepts and storedRef keeps on reload. */
export function normalizeRefs(refs: unknown, project: string, roots: string[] = [project]): string[] | string {
  if (!Array.isArray(refs) || !refs.length || refs.length > PIN_PATHS) return `refs must list 1 to ${PIN_PATHS} files, each with an optional :line or :start-end`;
  const normalized: string[] = [];
  for (const entry of refs) {
    if (typeof entry !== 'string' || !entry.trim()) return 'refs must be nonempty strings';
    if (entry.length > PIN_REF_CHARS) return `refs must be at most ${PIN_REF_CHARS} characters each`;
    const ref = entry.trim();
    const lines = ref.match(LINES);
    if (lines && (Number(lines[1]) < 1 || (lines[2] !== undefined && Number(lines[2]) < Number(lines[1])))) return `${entry}: lines start at 1 and a range ends at or after its start`;
    const file = normalizePaths([refPath(ref)], project, roots);
    if (typeof file === 'string') return file.replace(/^paths/, 'refs');
    const stored = `${file[0]}${lines ? lines[0] : ''}`;
    // The rule a board file is read back with (storedRef), so a ref accepted now is not dropped on reload.
    if (!storedRef(stored)) return `${entry}: refs may not contain a backslash or a control character`;
    normalized.push(stored);
  }
  return [...new Set(normalized)];
}

/**
 * A stored ref, checked without the filesystem: a board file is data that may be corrupt or
 * hand-edited, and what normalizeRefs wrote is a project-relative path without `.` or `..`
 * segments, or an absolute path in a write root, with an optional line suffix. Control
 * characters are refused, so a ref cannot add lines to a digest.
 */
function storedRef(ref: unknown): ref is string {
  if (typeof ref !== 'string' || !ref || ref.length > PIN_REF_CHARS || /[\u0000-\u001f\u007f\\]/.test(ref)) return false;
  const file = refPath(ref);
  if (file === '.') return true;
  const absolute = file.startsWith('/') || /^[A-Za-z]:\//.test(file);
  const segments = (absolute ? file.replace(/^([A-Za-z]:)?\//, '') : file).split('/');
  return !segments.some(segment => !segment || segment === '.' || segment === '..');
}

/**
 * A pin read back from a board file with rev, refs and paths it cannot trust dropped: a
 * malformed value would throw in rendering, and a rev reaches git's argv. The pin itself is
 * kept and renders without them. `stale` is computed on read and never stored.
 */
export function storedPin(pin: Pin): Pin {
  // Fields are deleted in place on a copy, so a pin keeps its key order and an old pin serializes as before.
  const kept: Pin = { ...pin };
  delete kept.stale;
  if ('rev' in kept && !(typeof kept.rev === 'string' && PIN_REV.test(kept.rev))) delete kept.rev;
  if ('refs' in kept) {
    const refs = Array.isArray(kept.refs) ? [...new Set(kept.refs.filter(storedRef))].slice(0, PIN_PATHS) : [];
    if (refs.length) kept.refs = refs; else delete kept.refs;
  }
  if ('paths' in kept && !(Array.isArray(kept.paths) && kept.paths.every(entry => typeof entry === 'string'))) delete kept.paths;
  return kept;
}

/** Whether stale() may take this pin's rev and refs to git: a pin made in memory is checked too. */
export const checkable = (pin: Pin) => typeof pin.rev === 'string' && PIN_REV.test(pin.rev) && Array.isArray(pin.refs) && pin.refs.length > 0 && pin.refs.every(storedRef);

/** Two paths overlap when one is the other or contains it; '.' is the whole project. */
const contains = (outer: string, inner: string) => path.isAbsolute(outer) === path.isAbsolute(inner) && (outer === '.' || inner === outer || inner.startsWith(outer.endsWith('/') ? outer : `${outer}/`));

export function overlapping(a: string[], b: string[]) {
  return a.filter(left => b.some(right => contains(left, right) || contains(right, left)));
}

export const live = (pin: Pin) => !pin.released;

/** `stale`: the pin's refs whose file changed since its rev (board-staleness.ts). */
export function renderPin(pin: Pin, stale?: readonly string[]) {
  const where = pin.paths?.length ? ` [${pin.paths.join(', ')}]` : '';
  const refs = pin.refs?.length ? ` refs [${pin.refs.join(', ')}]${pin.rev ? `@${pin.rev.slice(0, 12)}` : ''}` : '';
  const mark = stale?.length ? ` (may be stale: ${stale.map(refPath).join(', ')} changed since ${pin.rev!.slice(0, 12)})` : '';
  return `${pin.kind} ${pin.id} by ${pin.agent}${pin.task ? ` for task ${pin.task}` : ''}${where}${refs}${mark}: ${pin.body}`;
}

/** What an agent should know before it starts: live claims, then recent decisions and findings. */
export function renderBoard(pins: Pin[], limit = DIGEST_CHARS, stale?: ReadonlyMap<string, readonly string[]>) {
  const claims = pins.filter(pin => pin.kind === 'claim' && live(pin));
  const notes = pins.filter(pin => pin.kind !== 'claim' && live(pin)).reverse();
  if (!claims.length && !notes.length) return '';
  const lines = ['Project board (shared by every agent on this project; read more with alp_board):'];
  let size = lines[0].length;
  for (const pin of [...claims, ...notes]) {
    const line = `- ${renderPin(pin, stale?.get(pin.id))}`;
    if (size + line.length > limit) {
      lines.push('- … more on alp_board');
      break;
    }
    lines.push(line);
    size += line.length;
  }
  return lines.join('\n');
}
