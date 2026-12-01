import { spawn } from 'node:child_process';
import { gitEnvironment } from '../assignments/isolation/workspace.ts';
import { checkable, live, refPath, type Pin } from './board.ts';

/**
 * Which refs of a decision or finding may be stale (plans/reference/ALPD.md §18): a ref is
 * stale when its file changed in the project's git checkout since the pin's `rev`, committed
 * (`rev`..HEAD) or not (HEAD against the working tree and index). Unknown revisions, a project
 * that is not a git checkout, a git that fails or is slow: no mark, never an error.
 *
 * Cost per check: nothing for a board without rev and refs; otherwise one `rev-parse HEAD` and
 * one `diff HEAD` for the working tree, run together, plus one `diff rev HEAD` per revision not
 * seen at this HEAD before; those are cached, since a commit range never changes, and an
 * unknown revision is not asked about again for UNKNOWN_KEPT_MS.
 */

/** A check that takes longer leaves its pins unmarked. */
const GIT_TIMEOUT_MS = 2000;
/** Cached rev..HEAD ranges, dropped oldest first. */
const RANGES_KEPT = 256;
/** Output read from one git call; a larger diff is treated as unknown. */
const GIT_OUTPUT_BYTES = 8 * 1024 * 1024;

export type StaleRefs = ReadonlyMap<string, string[]>;

type Git = (cwd: string, args: string[]) => Promise<string | undefined>;

/** An unknown revision is asked about again after this long, at the same HEAD. */
const UNKNOWN_KEPT_MS = 30_000;

type Spawn = typeof spawn;

/** Runs git with a timeout and an output limit: stdout of a successful call, or undefined on failure, timeout or oversized output. */
export function gitRunner({ start = spawn as Spawn, timeoutMs = GIT_TIMEOUT_MS, outputBytes = GIT_OUTPUT_BYTES }: { start?: Spawn, timeoutMs?: number, outputBytes?: number } = {}): Git {
  return (cwd, args) => new Promise(resolve => {
    let child: ReturnType<Spawn>;
    try {
      child = start('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: gitEnvironment() });
    } catch { resolve(undefined); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (output: string | undefined) => { if (done) return; done = true; clearTimeout(timer); resolve(output); };
    // Not unref'd: the timeout must fire even when nothing else holds the event loop open.
    const timer = setTimeout(() => { child.kill(); finish(undefined); }, timeoutMs);
    child.stdout!.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > outputBytes) { child.kill(); finish(undefined); return; }
      chunks.push(chunk);
    });
    child.once('error', () => finish(undefined));
    child.once('close', code => finish(code === 0 ? Buffer.concat(chunks).toString('utf8') : undefined));
  });
}

const runGit = gitRunner();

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

export function createStaleness(run: Git = runGit, now: () => number = Date.now) {
  let running = 0;
  const queued: Array<() => void> = [];
  // A finished call hands its slot straight to the next queued one, so no new caller slips in between.
  const git: Git = async (cwd, args) => {
    if (running < GIT_CONCURRENCY) running++;
    else await new Promise<void>(resolve => queued.push(resolve));
    try { return await run(cwd, args); } finally { const next = queued.shift(); if (next) next(); else running--; }
  };
  /** rev..HEAD answers, and unknown revisions until `until`. */
  const ranges = new Map<string, { changed: Promise<Set<string> | undefined>, until?: number }>();

  /** Files changed between two commits; undefined when `rev` is unknown here. */
  function range(project: string, rev: string, head: string) {
    const key = `${project}\0${rev}\0${head}`;
    const cached = ranges.get(key);
    if (cached && (cached.until === undefined || cached.until > now())) return cached.changed;
    // `rev` is hex (checkable) and `--end-of-options` (git 2.24) ends options before it anyway.
    const changed = rev === head || head.startsWith(rev) ? Promise.resolve(new Set<string>())
      // A runner that throws counts as an unknown revision, so `changed` never rejects.
      : git(project, ['diff', '--name-only', '-z', '--no-renames', '--relative', '--end-of-options', `${rev}^{commit}`, head, '--']).then(output => output === undefined ? undefined : changedSet(output), () => undefined);
    const entry: { changed: typeof changed, until?: number } = { changed };
    ranges.delete(key);
    ranges.set(key, entry);
    // An unknown revision may arrive later (a fetch), and a failed or slow git may recover: asked about again after a while.
    void changed.then(set => { if (!set) entry.until = now() + UNKNOWN_KEPT_MS; });
    while (ranges.size > RANGES_KEPT) ranges.delete(ranges.keys().next().value!);
    return changed;
  }

  /** Pin id → its refs whose file changed since its rev; pins with none are left out. */
  async function stale(project: string, pins: readonly Pin[]): Promise<StaleRefs> {
    // A board read never fails because of staleness: any error means no marks.
    try { return await check(project, pins); } catch { return new Map(); }
  }

  async function check(project: string, pins: readonly Pin[]): Promise<StaleRefs> {
    const marked = new Map<string, string[]>();
    const tracked = pins.filter(pin => pin.kind !== 'claim' && live(pin) && checkable(pin));
    if (!tracked.length) return marked;
    // Spawning git dominates (about 30 ms a call on macOS), so the two calls every read needs run together.
    const [head, working] = await Promise.all([
      headOf(project, git),
      git(project, ['diff', '--name-only', '-z', '--no-renames', '--relative', '--end-of-options', 'HEAD', '--']).then(output => changedSet(output ?? '')),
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
