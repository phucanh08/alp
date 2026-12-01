import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initProject } from '@anhlp/alp-core/init';
import { createAlpRuntime, renderBoard, renderPin } from '@anhlp/alp-runtime';
import { createStaleness, gitRunner } from '../src/board/board-staleness.ts';
import { normalizeRefs, storedPin, type Pin } from '../src/board/board.ts';
import { teardown } from '../../../test/support/teardown.ts';

// `any`: the app-server messages the fake answers and sends are JSON of every shape.
type Message = any;
type Handler = (method: string, params: Message) => Message;
type Fake = {
  cwd: string, calls: { method: string, params: Message }[], threadId: string, turnId: string,
  notification?: Handler, serverRequest?: Handler,
  initialize(): Promise<void>, onNotification(fn: Handler): void, onFailure(fn: unknown): void, onRequest(fn: Handler): void,
  close(): Promise<void>, request(method: string, params: Message): Promise<Message>,
  call(tool: string, args: Message, callId: string): Promise<Message>,
};

function fakeTransport(fakes: Fake[]) {
  return (cwd: string) => {
    const index = fakes.length;
    const fake: Fake = {
      cwd, calls: [], threadId: `thread-${index}`, turnId: `turn-${index}`,
      async initialize() {},
      onNotification(fn) { this.notification = fn; }, onFailure() {}, onRequest(fn) { this.serverRequest = fn; },
      async close() {},
      async request(method, params) {
        this.calls.push({ method, params });
        if (method.startsWith('thread/')) return { thread: { id: this.threadId } };
        if (method === 'turn/start') return { turn: { id: this.turnId } };
        return {};
      },
      async call(tool, args, callId) {
        return JSON.parse((await this.serverRequest!('item/tool/call', { threadId: this.threadId, turnId: this.turnId, callId, namespace: null, tool, arguments: args })).contentItems[0].text);
      },
    };
    fakes.push(fake);
    return fake;
  };
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
const commit = (cwd: string, message: string) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', message); return git(cwd, 'rev-parse', 'HEAD'); };

async function repository(t: TestContext) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'alp-board-stale-')));
  teardown(t)(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, 'project');
  await mkdir(path.join(project, 'src'), { recursive: true });
  await writeFile(path.join(project, 'src/a.ts'), 'a\n');
  await writeFile(path.join(project, 'src/b.ts'), 'b\n');
  await writeFile(path.join(project, 'README.md'), 'r\n');
  git(project, 'init', '--quiet', '-b', 'main');
  git(project, 'config', 'core.autocrlf', 'false');
  return { directory, project, first: commit(project, 'init') };
}

const note = (id: string, fields: Partial<Pin>): Pin => ({ id, project: '/p', kind: 'finding', body: id, agent: 'peer', sessionId: 's', rootId: 'r', at: '2026-12-01T00:00:00.000Z', ...fields });

test('refs are stale once their file changes since rev, committed or not; unknown revs and non-git projects mark nothing', async t => {
  const { directory, project, first } = await repository(t);
  const { stale } = createStaleness();
  const pins = [
    note('p-a', { rev: first, refs: ['src/a.ts:3', 'src/b.ts'] }),
    note('p-dir', { rev: first.slice(0, 7), refs: ['src'] }),
    note('p-old', {}),
    note('p-unknown', { rev: 'deadbeefdeadbeef', refs: ['src/a.ts'] }),
    note('p-claim', { kind: 'claim', rev: first, refs: ['src/a.ts'] }),
  ];
  assert.deepEqual([...await stale(project, pins)], [], 'nothing changed yet');

  await writeFile(path.join(project, 'src/a.ts'), 'a edited\n');
  assert.deepEqual(Object.fromEntries(await stale(project, pins)), { 'p-a': ['src/a.ts:3'], 'p-dir': ['src'] }, 'an uncommitted edit counts');
  commit(project, 'edit a');
  assert.deepEqual(Object.fromEntries(await stale(project, pins)), { 'p-a': ['src/a.ts:3'], 'p-dir': ['src'] }, 'and so does a commit');
  await writeFile(path.join(project, 'README.md'), 'r edited\n');
  const after = commit(project, 'edit readme');
  assert.deepEqual(Object.fromEntries(await stale(project, [note('p-new', { rev: after, refs: ['src/a.ts'] })])), {}, 'a pin at the new HEAD is fresh');

  const elsewhere = path.join(directory, 'plain');
  await mkdir(elsewhere);
  assert.deepEqual([...await stale(elsewhere, pins)], [], 'not a git checkout');
});

test('the digest marks stale refs; pins without rev and refs render as before', () => {
  const old = note('p-old', { paths: ['src'] });
  assert.equal(renderPin(old), 'finding p-old by peer [src]: p-old');
  const fresh = note('p-new', { rev: 'abcdef0123456789abcdef0123456789abcdef01', refs: ['src/a.ts:3'] });
  assert.equal(renderPin(fresh), 'finding p-new by peer refs [src/a.ts:3]@abcdef012345: p-new');
  assert.equal(renderPin(fresh, ['src/a.ts:3']), 'finding p-new by peer refs [src/a.ts:3]@abcdef012345 (may be stale: src/a.ts changed since abcdef012345): p-new');
  const digest = renderBoard([old, fresh], undefined, new Map([['p-new', ['src/a.ts:3']]]));
  assert.match(digest, /- finding p-old by peer \[src\]: p-old/);
  assert.match(digest, /p-new .*\(may be stale: src\/a\.ts changed since abcdef012345\)/);
  assert.equal(renderBoard([old]), renderBoard([old], undefined, new Map()));
});

test('refs are normalized like paths and keep their line suffix', () => {
  const project = path.resolve('/work/project');
  assert.deepEqual(normalizeRefs(['./src/a.ts:12', 'src/b.ts:3-9', 'src/c.ts', 'src/a.ts:12'], project), ['src/a.ts:12', 'src/b.ts:3-9', 'src/c.ts']);
  assert.match(normalizeRefs(['../outside.ts:1'], project) as string, /outside the project/);
  assert.match(normalizeRefs(['src/a.ts:9-3'], project) as string, /range/);
  assert.match(normalizeRefs([], project) as string, /refs must list/);
  // What storedPin would drop on reload is refused at write time instead (a POSIX name may hold a backslash).
  for (const ref of ['src/a\\b.ts:1', 'src/a\nb.ts', 'src/a\u0007.ts']) {
    assert.match(normalizeRefs([ref], project) as string, /backslash or a control character/, JSON.stringify(ref));
  }
  const kept = normalizeRefs(['src/a.ts:1'], project) as string[];
  assert.deepEqual(storedPin(note('p-1', { rev: 'a'.repeat(40), refs: kept })).refs, kept);
});

test('alp_pin fills rev from HEAD, alp_board, board() and a new assignment\'s digest mark a pin whose ref changed', async t => {
  const { directory, project, first } = await repository(t);
  await initProject(project);
  await writeFile(path.join(project, '.alp/settings.json'), JSON.stringify({ delegation: { main: ['peer'] }, workflow: { maxPeers: 3 } }));
  commit(project, 'alp');
  const head = git(project, 'rev-parse', 'HEAD');
  const fakes: Fake[] = [];
  const runtime = createAlpRuntime({ assignmentResultFile: path.join(directory, 'results.json'), transport: fakeTransport(fakes), runLogDir: path.join(directory, 'runs') });
  teardown(t)(() => runtime.shutdown());
  await runtime.open('root', { cwd: project, mode: 'workspace-write', persist: true });
  const main = fakes.at(-1)!;
  await runtime.prompt('root', { clientMessageId: 'root-1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });

  const pinned = await main.call('alp_pin', { kind: 'finding', body: 'a.ts line 1 is wrong', refs: ['src/a.ts:1'] }, 'pin-1');
  assert.equal(pinned.rev, head, 'rev defaults to the HEAD of the pinning checkout');
  assert.deepEqual(pinned.refs, ['src/a.ts:1']);
  const explicit = await main.call('alp_pin', { kind: 'decision', body: 'keep b.ts', refs: ['src/b.ts'], rev: first.toUpperCase() }, 'pin-2');
  assert.equal(explicit.rev, first);
  await main.call('alp_pin', { kind: 'finding', body: 'no refs' }, 'pin-3');
  assert.match((await main.call('alp_pin', { kind: 'claim', body: 'x', paths: ['src'], refs: ['src/a.ts'] }, 'pin-4')).error, /decision or finding/);
  assert.match((await main.call('alp_pin', { kind: 'finding', body: 'x', refs: ['src/a.ts'], rev: 'HEAD' }, 'pin-5')).error, /hex/);

  const fresh = await main.call('alp_board', {}, 'board-1');
  assert.ok(fresh.notes.every((pin: Pin) => pin.stale === undefined), JSON.stringify(fresh.notes));

  await writeFile(path.join(project, 'src/a.ts'), 'a edited\n');
  const board = await main.call('alp_board', {}, 'board-2');
  const byBody = (body: string) => board.notes.find((pin: Pin) => pin.body === body);
  assert.deepEqual(byBody('a.ts line 1 is wrong').stale, ['src/a.ts:1']);
  assert.equal(byBody('keep b.ts').stale, undefined);
  assert.equal(byBody('no refs').stale, undefined);
  assert.equal(byBody('no refs').rev, undefined);
  const listed = await runtime.board(project);
  assert.deepEqual(listed.find(pin => pin.id === pinned.pinned)!.stale, ['src/a.ts:1']);
  await writeFile(path.join(project, 'src/a.ts'), 'a\n');
  assert.equal((await runtime.board(project)).find(pin => pin.id === pinned.pinned)!.stale, undefined, 'stale is computed on each read, never stored');
  await writeFile(path.join(project, 'src/a.ts'), 'a edited\n');

  await main.call('alp_delegate', { agent: 'peer', task: 'Look at a.ts', mode: 'read-only', wait: false }, 'delegate-1');
  const child = fakes.at(-1)!;
  const prompt = JSON.stringify(child.calls.filter(call => call.method === 'turn/start').map(call => call.params.input));
  assert.match(prompt, new RegExp(`${pinned.pinned} by \\S+ refs \\[src/a\\.ts:1\\]@${head.slice(0, 12)} \\(may be stale: src/a\\.ts changed since ${head.slice(0, 12)}\\)`));
  assert.match(prompt, new RegExp(`${explicit.pinned} by \\S+ refs \\[src/b\\.ts\\]@${first.slice(0, 12)}: keep b\\.ts`));
});

const HEAD = 'a'.repeat(40);
/** A fake git: HEAD is `head()`, the working tree is clean, and only revs in `known` exist. */
function fakeGit(known: Set<string>, head = () => HEAD) {
  const calls: string[][] = [];
  const run = async (_cwd: string, args: string[]) => {
    calls.push(args);
    if (args[0] === 'rev-parse') return `${head()}\n`;
    const end = args.indexOf('--end-of-options');
    const revs = args.slice(end + 1, args.indexOf('--'));
    if (revs.length === 1) return '';
    return known.has(revs[0].replace('^{commit}', '')) ? 'src/a.ts\0' : undefined;
  };
  return { calls, run };
}

test('hostile stored rev and refs never reach git as options and never break a read', async t => {
  const hostile: Array<Record<string, unknown>> = [
    { rev: '--output=/tmp/x', refs: ['src/a.ts'] },
    { rev: '-cfoo=bar', refs: ['src/a.ts'] },
    { rev: 'HEAD~1', refs: ['src/a.ts'] },
    { rev: 'b'.repeat(40), refs: 'src/a.ts' },
    { rev: 'b'.repeat(40), refs: [7, null, {}] },
    { rev: 'b'.repeat(40), refs: ['../outside.ts', '/etc/../x', 'src/./a.ts', 'a\nb', 'src\\a.ts', ''] },
    { rev: 12345, refs: ['src/a.ts'], paths: 'src' },
  ];
  const pins = hostile.map((fields, index) => note(`p-${index}`, fields as unknown as Partial<Pin>));
  const { calls, run } = fakeGit(new Set(['b'.repeat(40)]));
  const { stale } = createStaleness(run);
  assert.deepEqual([...await stale('/p', pins)], [], 'no hostile pin is checked');
  assert.equal(calls.length, 0, 'git never ran for them');

  for (const pin of pins) {
    const kept = storedPin(pin);
    assert.ok(kept.rev === undefined || /^[0-9a-f]{40}$/.test(kept.rev), `${pin.id} rev ${kept.rev}`);
    assert.ok(kept.refs === undefined || kept.refs.every(ref => !ref.includes('..') && !ref.includes('\n')), `${pin.id} refs ${kept.refs}`);
    assert.doesNotThrow(() => renderBoard([kept]));
  }
  assert.equal(storedPin(pins[6]).paths, undefined, 'paths that are not a string list are dropped');
  assert.deepEqual(storedPin(note('p-ok', { rev: 'b'.repeat(40), refs: ['src/a.ts:3', '.', '/abs/file.ts', '../x'], stale: ['src/a.ts:3'] })),
    note('p-ok', { rev: 'b'.repeat(40), refs: ['src/a.ts:3', '.', '/abs/file.ts'] }), 'good refs kept, a stored stale dropped');
  const old = note('p-old', { paths: ['src'], task: 't-1' });
  assert.equal(JSON.stringify(storedPin(old)), JSON.stringify(old), 'an old pin reads back unchanged, key order included');

  // A good pin beside them: every argument after --end-of-options is data and none is an option.
  await stale('/p', [...pins, note('p-good', { rev: 'b'.repeat(40), refs: ['src/a.ts'] })]);
  assert.ok(calls.length >= 3);
  for (const args of calls) {
    const end = args.indexOf('--end-of-options');
    if (args[0] === 'rev-parse') { assert.deepEqual(args, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']); continue; }
    assert.deepEqual(args.slice(0, end), ['diff', '--name-only', '-z', '--no-renames', '--relative']);
    assert.ok(args.slice(end + 1, -1).every(arg => !arg.startsWith('-')), args.join(' '));
    assert.equal(args.at(-1), '--');
  }

  // A stale() that throws inside still answers: no marks.
  const broken = createStaleness(async () => { throw new Error('boom'); });
  assert.deepEqual([...await broken.stale('/p', [note('p-good', { rev: 'b'.repeat(40), refs: ['src/a.ts'] })])], []);
  const weird = note('p-weird', { rev: 'b'.repeat(40) });
  Object.defineProperty(weird, 'refs', { get() { throw new Error('getter'); }, enumerable: true });
  assert.deepEqual([...await stale('/p', [weird])], []);
});

test('a corrupt board file still reads through board(), alp_board and the digest, and writes nothing through git', async t => {
  const { directory, project } = await repository(t);
  await initProject(project);
  await writeFile(path.join(project, '.alp/settings.json'), JSON.stringify({ delegation: { main: ['peer'] }, workflow: { maxPeers: 3 } }));
  const head = commit(project, 'alp');
  const boards = path.join(directory, 'boards');
  await mkdir(boards);
  const target = path.join(directory, 'written-by-git');
  const pin = (id: string, fields: Record<string, unknown>) => JSON.stringify({ pin: { id, project, kind: 'finding', body: id, agent: 'peer', sessionId: 's', rootId: 'r', at: '2026-12-01T00:00:00.000Z', ...fields } });
  await writeFile(path.join(boards, `${createHash('sha256').update(project).digest('hex').slice(0, 16)}.jsonl`), [
    pin('p-output', { rev: `--output=${target}`, refs: ['src/a.ts'] }),
    pin('p-config', { rev: '-c', refs: ['src/a.ts'] }),
    pin('p-string-refs', { rev: head, refs: 'src/a.ts' }),
    pin('p-bad-refs', { rev: head, refs: [1, '../../etc/passwd', 'x\ny'] }),
    pin('p-bad-paths', { paths: { a: 1 } }),
    '{"pin": "not an object"}',
    'not json',
    pin('p-good', { rev: head, refs: ['src/a.ts:1'] }),
  ].join('\n') + '\n');
  await writeFile(path.join(project, 'src/a.ts'), 'a edited\n');

  const fakes: Fake[] = [];
  const runtime = createAlpRuntime({ assignmentResultFile: path.join(directory, 'results.json'), transport: fakeTransport(fakes), runLogDir: path.join(directory, 'runs'), boardDir: boards });
  teardown(t)(() => runtime.shutdown());
  const listed = await runtime.board(project);
  assert.deepEqual(listed.map(entry => entry.id).sort(), ['p-bad-paths', 'p-bad-refs', 'p-config', 'p-good', 'p-output', 'p-string-refs']);
  const byId = (id: string) => listed.find(entry => entry.id === id)!;
  assert.deepEqual(byId('p-good').stale, ['src/a.ts:1']);
  assert.equal(byId('p-output').rev, undefined);
  assert.equal(byId('p-output').stale, undefined);
  assert.equal(byId('p-string-refs').refs, undefined);
  assert.equal(byId('p-bad-refs').refs, undefined);
  assert.equal(byId('p-bad-paths').paths, undefined);

  await runtime.open('root', { cwd: project, mode: 'workspace-write', persist: true });
  const main = fakes.at(-1)!;
  await runtime.prompt('root', { clientMessageId: 'root-1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const board = await main.call('alp_board', {}, 'board-1');
  assert.equal(board.notes.length, 6);
  await main.call('alp_delegate', { agent: 'peer', task: 'Look', mode: 'read-only', wait: false }, 'delegate-1');
  const prompt = JSON.stringify(fakes.at(-1)!.calls.filter(call => call.method === 'turn/start').map(call => call.params.input));
  assert.match(prompt, /p-good by peer refs \[src\/a\.ts:1\]@\w+ \(may be stale/);
  assert.match(prompt, /finding p-output by peer refs \[src\/a\.ts\]: p-output/, "rev dropped, its good refs kept, no mark");
  await assert.rejects(access(target), 'git wrote no file');
});

test('git calls never exceed the concurrency limit, even when a caller arrives as a slot is handed over', async () => {
  let inflight = 0;
  let most = 0;
  const held: Array<() => void> = [];
  // rev..HEAD diffs wait until the test lets them finish; HEAD and working-tree calls finish on their own.
  const run = (_cwd: string, args: string[]) => {
    inflight++;
    most = Math.max(most, inflight);
    return new Promise<string>(resolve => {
      const done = () => { inflight--; resolve(args[0] === 'rev-parse' ? `${HEAD}\n` : ''); };
      if (args.some(arg => arg.endsWith('^{commit}') && arg !== 'HEAD^{commit}')) held.push(done);
      else setImmediate(done);
    });
  };
  const { stale } = createStaleness(run);
  const board = (offset: number, count: number) => Array.from({ length: count }, (_, i) => note(`p-${offset}-${i}`, { rev: (0x1000000 + offset * 1000 + i).toString(16), refs: ['src/a.ts'] }));
  const reads: Promise<unknown>[] = [stale('/a', board(1, 20))];
  while (held.length < 16) await new Promise(resolve => setImmediate(resolve));
  // Finish one call and, a few microtasks later, start a new read: it must wait for the slot the queued call was given.
  for (let depth = 0; depth < 4; depth++) {
    let start = () => { reads.push(stale(`/b${depth}`, board(depth + 2, 1))); };
    for (let i = 0; i < depth; i++) { const inner = start; start = () => queueMicrotask(inner); }
    held.shift()!();
    queueMicrotask(start);
    await new Promise(resolve => setImmediate(resolve));
  }
  while (held.length || inflight) { held.shift()?.(); await new Promise(resolve => setImmediate(resolve)); }
  await Promise.all(reads);
  assert.equal(most, 16, 'sixteen at once, never more');
});

test('a git runner that rejects gives no marks, leaves no unhandled rejection and is asked again later', async t => {
  let clock = 0;
  let throwing = true;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => { process.off('unhandledRejection', onUnhandled); });
  const { calls, run } = fakeGit(new Set(['c'.repeat(40)]));
  const { stale } = createStaleness(async (cwd, args) => {
    if (throwing && args.includes(`${'c'.repeat(40)}^{commit}`)) { calls.push(args); throw new Error('runner failed'); }
    return run(cwd, args);
  }, () => clock);
  const pins = [note('p-1', { rev: 'c'.repeat(40), refs: ['src/a.ts'] })];
  const asked = () => calls.filter(args => args.includes(`${'c'.repeat(40)}^{commit}`)).length;

  assert.deepEqual([...await stale('/p', pins)], []);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
  throwing = false;
  await stale('/p', pins);
  assert.equal(asked(), 1, 'a failure is kept like an unknown rev');
  clock += 30_001;
  assert.deepEqual(Object.fromEntries(await stale('/p', pins)), { 'p-1': ['src/a.ts'] });
  assert.equal(asked(), 2);
});

test('unknown revisions are cached briefly; a new HEAD asks again', async () => {
  let clock = 0;
  let head = HEAD;
  const known = new Set<string>();
  const { calls, run } = fakeGit(known, () => head);
  const { stale } = createStaleness(run, () => clock);
  const pins = [note('p-1', { rev: 'c'.repeat(40), refs: ['src/a.ts'] })];
  const asked = () => calls.filter(args => args.includes(`${'c'.repeat(40)}^{commit}`)).length;

  assert.deepEqual([...await stale('/p', pins)], []);
  assert.equal(asked(), 1);
  clock += 10_000;
  await stale('/p', pins);
  assert.equal(asked(), 1, 'within 30 s an unknown rev is not asked again');
  clock += 25_000;
  known.add('c'.repeat(40));
  assert.deepEqual(Object.fromEntries(await stale('/p', pins)), { 'p-1': ['src/a.ts'] }, 'after it, a fetched rev is found');
  assert.equal(asked(), 2);
  await stale('/p', pins);
  assert.equal(asked(), 2, 'a known range is cached');
  head = 'd'.repeat(40);
  await stale('/p', pins);
  assert.equal(asked(), 3, 'a new HEAD invalidates the range');
  assert.equal(calls.at(-1)!.at(-2), head);
});

/** A spawned git that answers by `script`. */
function fakeSpawn(script: (child: EventEmitter & { stdout: PassThrough }) => void) {
  const killed: string[] = [];
  const start = (() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() { killed.push('kill'); return true; } });
    setImmediate(() => script(child));
    return child;
  }) as unknown as NonNullable<NonNullable<Parameters<typeof gitRunner>[0]>['start']>;
  return { start, killed };
}

test('the git runner gives up on a slow call and on oversized output, and kills the process', async () => {
  const slow = fakeSpawn(() => {});
  assert.equal(await gitRunner({ start: slow.start, timeoutMs: 20 })('/p', ['status']), undefined);
  assert.deepEqual(slow.killed, ['kill']);

  const big = fakeSpawn(child => { child.stdout.write(Buffer.alloc(600)); child.stdout.write(Buffer.alloc(600)); setImmediate(() => child.emit('close', 0)); });
  assert.equal(await gitRunner({ start: big.start, outputBytes: 1000 })('/p', ['diff']), undefined);
  assert.deepEqual(big.killed, ['kill']);

  const fine = fakeSpawn(child => { child.stdout.write('src/a.ts\0'); setImmediate(() => child.emit('close', 0)); });
  assert.equal(await gitRunner({ start: fine.start, outputBytes: 1000 })('/p', ['diff']), 'src/a.ts\0');
  const failed = fakeSpawn(child => child.emit('close', 128));
  assert.equal(await gitRunner({ start: failed.start })('/p', ['diff']), undefined);
  const missing = fakeSpawn(child => child.emit('error', new Error('ENOENT')));
  assert.equal(await gitRunner({ start: missing.start })('/p', ['diff']), undefined);
});
