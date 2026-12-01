import { spawn } from 'node:child_process';
import { gitEnvironment } from '../assignments/isolation/workspace.ts';
import { live, refPath, type Pin } from './board.ts';

/**
 * Which refs of a decision or finding may be stale (plans/reference/ALPD.md §18): a ref is
 * stale when its file changed in the project's git checkout since the pin's `rev`, committed
 * (`rev`..HEAD) or not (HEAD against the working tree and index). Unknown revisions, a project
 * that is not a git checkout, a git that fails or is slow: no mark, never an error.
 *
 * Cost per check: nothing for a board without rev and refs; otherwise one `rev-parse HEAD` and
 * one `diff HEAD` for the working tree, run together, plus one `diff rev HEAD` per revision not
 * seen at this HEAD before; those are cached, since a commit range never changes.
 */

/** A check that takes longer leaves its pins unmarked. */
const GIT_TIMEOUT_MS = 2000;
/** Cached rev..HEAD ranges, dropped oldest first. */
const RANGES_KEPT = 256;
/** Output read from one git call; a larger diff is treated as unknown. */
const GIT_OUTPUT_BYTES = 8 * 1024 * 1024;

export type StaleRefs = ReadonlyMap<string, string[]>;

type Git = (cwd: string, args: string[]) => Promise<string | undefined>;

/** stdout of a successful git call, or undefined: failure, timeout or oversized output. */
const runGit: Git = (cwd, args) => new Promise(resolve => {
  let child;
  try {
    child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: gitEnvironment() });
  } catch { resolve(undefined); return; }
  const chunks: Buffer[] = [];
  let size = 0;
  const timer = setTimeout(() => { child.kill(); resolve(undefined); }, GIT_TIMEOUT_MS);
  timer.unref?.();
  child.stdout!.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > GIT_OUTPUT_BYTES) { child.kill(); clearTimeout(timer); resolve(undefined); return; }
    chunks.push(chunk);
  });
  child.once('error', () => { clearTimeout(timer); resolve(undefined); });
  child.once('close', code => { clearTimeout(timer); resolve(code === 0 ? Buffer.concat(chunks).toString('utf8') : undefined); });
});

/** The changed files and every directory above them, project-relative with '/'. */
function changedSet(output: string) {
  const changed = new Set<string>();
  for (const file of output.split('\0')) {
    if (!file) continue;
    const parts = file.split('/');
    for (let i = 1; i <= parts.length; i++) changed.add(parts.slice(0, i).join('/'));
  }
  return changed;
}

/** HEAD of the git checkout at `directory`, or undefined outside git. */
export async function headOf(directory: string, git: Git = runGit) {
  const head = (await git(directory, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']))?.trim();
  return head && /^[0-9a-f]{40,64}$/.test(head) ? head : undefined;
}

/** git calls a board check runs at once; a board of 200 pins at 200 revisions must not spawn 200. */
const GIT_CONCURRENCY = 16;

export function createStaleness(run: Git = runGit) {
  let running = 0;
  const queued: Array<() => void> = [];
  const git: Git = async (cwd, args) => {
    if (running >= GIT_CONCURRENCY) await new Promise<void>(resolve => queued.push(resolve));
    running++;
    try { return await run(cwd, args); } finally { running--; queued.shift()?.(); }
  };
  const ranges = new Map<string, Promise<Set<string> | undefined>>();

  /** Files changed between two commits; undefined when `rev` is unknown here. */
  function range(project: string, rev: string, head: string) {
    const key = `${project}\0${rev}\0${head}`;
    let changed = ranges.get(key);
    if (!changed) {
      changed = rev === head || head.startsWith(rev) ? Promise.resolve(new Set<string>())
        : git(project, ['diff', '--name-only', '-z', '--no-renames', '--relative', `${rev}^{commit}`, head, '--']).then(output => output === undefined ? undefined : changedSet(output));
      ranges.set(key, changed);
      // An unknown revision may arrive later (a fetch); only answers are kept.
      void changed.then(set => { if (!set && ranges.get(key) === changed) ranges.delete(key); });
      while (ranges.size > RANGES_KEPT) ranges.delete(ranges.keys().next().value!);
    }
    return changed;
  }

  /** Pin id → its refs whose file changed since its rev; pins with none are left out. */
  async function stale(project: string, pins: readonly Pin[]): Promise<StaleRefs> {
    const marked = new Map<string, string[]>();
    const tracked = pins.filter(pin => pin.kind !== 'claim' && live(pin) && pin.rev && pin.refs?.length);
    if (!tracked.length) return marked;
    // Spawning git dominates (about 30 ms a call on macOS), so the two calls every read needs run together.
    const [head, working] = await Promise.all([
      headOf(project, git),
      git(project, ['diff', '--name-only', '-z', '--no-renames', '--relative', 'HEAD', '--']).then(output => changedSet(output ?? '')),
    ]);
    if (!head) return marked;
    const revs = [...new Set(tracked.map(pin => pin.rev!))];
    const changes = await Promise.all(revs.map(rev => range(project, rev, head)));
    const byRev = new Map(revs.map((rev, index) => [rev, changes[index]]));
    for (const pin of tracked) {
      const committed = byRev.get(pin.rev!);
      if (!committed) continue;
      const refs = pin.refs!.filter(ref => {
        const file = refPath(ref);
        return file === '.' ? committed.size + working.size > 0 : committed.has(file) || working.has(file);
      });
      if (refs.length) marked.set(pin.id, refs);
    }
    return marked;
  }

  return { stale };
}
