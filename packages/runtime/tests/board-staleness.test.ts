import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initProject } from '@anhlp/alp-core/init';
import { createAlpRuntime, renderBoard, renderPin } from '@anhlp/alp-runtime';
import { createStaleness } from '../src/board/board-staleness.ts';
import { normalizeRefs, type Pin } from '../src/board/board.ts';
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
