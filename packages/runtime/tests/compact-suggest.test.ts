// t-55bb.8: at a task boundary with the whole tree idle, ALP suggests compacting main in the user's
// chat. It never compacts by itself; the user does with session.compact (runtime.compact), and that
// compaction keeps assignments, mail, gates, worktrees and the user's decisions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { initProject } from '@anhlp/alp-core/init';
import { addGate, createTask, getTask } from '@anhlp/alp-core/tasks';
import { compactSuggestDue, createAlpRuntime } from '@anhlp/alp-runtime';
import { fakeTransport, until } from '../../../test/support/fake-agent.ts';
import type { FakeAgent } from '../../../test/support/fake-agent.ts';
import { teardown } from '../../../test/support/teardown.ts';

// `any`: events are JSON of every shape; the tests read their fields.
type Json = any;

const CHECKPOINT = '**Assignment đang chạy:** none\n**Bước tiếp theo:** merge the parser worktree';
const settle = () => new Promise(resolve => setTimeout(resolve, 60));
const promptText = (call: { params: Json }) => call.params.input.map((part: { text?: string }) => part.text ?? '').join('\n');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

/** A runtime with main open on a fake agent; `fresh`: the runtime has no native compaction, so ALP starts a fresh conversation. */
async function open(t: TestContext, { language, fresh = false, repo = false, supervisor = false }: { language?: string, fresh?: boolean, repo?: boolean, supervisor?: boolean } = {}) {
  const defer = teardown(t);
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'alp-compact-suggest-')));
  defer(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const root = path.join(directory, 'project');
  await initProject(root);
  if (repo) {
    await writeFile(path.join(root, 'shared.txt'), 'one\n');
    git(root, 'init', '--quiet', '-b', 'main');
    git(root, 'config', 'core.autocrlf', 'false');
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init');
  }
  const runs = path.join(directory, 'runs');
  const agents: FakeAgent[] = [];
  const factory = fakeTransport(agents) as (...args: unknown[]) => FakeAgent;
  const transport = (...args: unknown[]) => {
    const agent = factory(...args);
    if (!fresh) return agent;
    const request = agent.request.bind(agent);
    agent.request = async (method, params) => {
      if (method === 'thread/compact/start') { agent.calls.push({ method, params }); throw new Error('unsupported'); }
      return request(method, params);
    };
    return agent;
  };
  const events: Json[] = [];
  const runtime = createAlpRuntime({ transport, ...(supervisor ? {} : { supervisor: false }), libraryDir: path.join(directory, 'home'), runLogDir: runs, ...(language ? { language } : {}), worktreeDir: path.join(directory, 'worktrees'), assignmentResultFile: path.join(directory, 'results.json') });
  defer(() => runtime.shutdown());
  runtime.onEvent(envelope => events.push(envelope.event));
  await runtime.open('root', { cwd: root, mode: 'workspace-write' });
  await runtime.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Ship the parser' }] });
  const log = async (event: string) => (await readFile(path.join(runs, 'root.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.event === event);
  const suggestions = () => events.filter(event => event.type === 'item' && event.item.kind === 'notice' && /alp compact root/.test(event.item.text)).map(event => event.item.text as string);
  const idle = () => until(() => runtime.snapshot('root')?.busy === false, 'main idle');
  return { root, runtime, agents, events, log, suggestions, idle, main: agents[0] };
}

/** Main closes a new task in its running turn. */
async function closeOne(root: string, main: FakeAgent, title: string) {
  const task = await createTask(root, { title }, 'user');
  const closed = await main.call('alp_task', { action: 'close', id: task.id, reason: 'done', summary: 'Shipped' });
  assert.equal(closed.task?.status, 'closed', JSON.stringify(closed));
  return task.id;
}

test('the decision: half the threshold or more, a ratio of the window; never on an unknown fill', () => {
  assert.equal(compactSuggestDue({ auto: true, threshold: 0.7 }, 0.34), false);
  assert.equal(compactSuggestDue({ auto: true, threshold: 0.7 }, 0.35), true);
  assert.equal(compactSuggestDue({ auto: false, threshold: 0.7 }, 0.95), true, 'with auto off nothing else compacts it');
  assert.equal(compactSuggestDue({ auto: true, threshold: 0.5 }, 0.3), true);
  assert.equal(compactSuggestDue({ auto: true, threshold: 0.7 }, undefined), false);
});

test('main closes a task and the tree is idle: one suggestion in chat, no compaction started, not shown again until a compaction', async t => {
  const { root, runtime, main, log, suggestions, idle } = await open(t, { language: 'en' });
  main.usage(50_000);
  const first = await closeOne(root, main, 'Parse headers');
  // Mid-turn: nothing yet.
  await settle();
  assert.equal(suggestions().length, 0, 'not while main\'s turn runs');
  main.finish('closed it');
  await until(() => suggestions().length === 1, 'the suggestion');
  assert.match(suggestions()[0], new RegExp(`Task ${first} was closed and nothing is running; main's context is about 50% full\\. .*Compact context.*alp compact root\\. ALP does not compact it by itself\\.`));
  const [logged] = await log('compact.suggested');
  assert.deepEqual([logged.task, logged.status, logged.fill, logged.agent], [first, 'closed', 0.5, 'main']);
  // Suggest only: no checkpoint turn, no compaction.
  await settle();
  assert.equal(main.started.length, 1);
  assert.deepEqual(await log('compact.started'), []);

  // Another boundary in the same context: no second suggestion.
  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'Next one' }] });
  await until(() => main.started.length === 2, 'the second turn');
  main.usage(60_000);
  await closeOne(root, main, 'Parse bodies');
  main.finish('closed it too');
  await idle();
  await settle();
  assert.equal(suggestions().length, 1, 'once per context');

  // The user takes it: the existing compactRequested flow, started by the user.
  assert.deepEqual(runtime.compact!('root'), { status: 'started' });
  await until(() => main.started.length === 3, 'the checkpoint turn');
  assert.match(promptText(main.started[2]), /The user asked to compact your context/);
  main.finish(CHECKPOINT);
  await until(() => main.calls.some(call => call.method === 'thread/compact/start'), 'the native compaction');
  main.compact(60_000, 8_000);
  await until(async () => (await log('compact')).length === 1, 'the compaction');
  assert.equal((await log('compact'))[0].trigger, 'manual');

  // A new context may be suggested again, at its next boundary.
  await idle();
  await runtime.prompt('root', { clientMessageId: 'm3', delivery: 'auto', content: [{ type: 'text', text: 'And the footer' }] });
  await until(() => main.turnId && main.started.some(call => promptText(call).includes('And the footer')), 'the turn after the compaction');
  main.usage(45_000);
  const third = await closeOne(root, main, 'Parse the footer');
  main.finish('done');
  await until(() => suggestions().length === 2, 'the suggestion in the new context');
  assert.match(suggestions()[1], new RegExp(`Task ${third} was closed`));
});

test('with the supervisor on, its review holds the suggestion until it ends', async t => {
  const { root, agents, main, suggestions } = await open(t, { supervisor: true });
  main.usage(50_000);
  await closeOne(root, main, 'Reviewed boundary');
  main.finish('closed it');
  await until(() => agents.some(agent => agent !== main && agent.turnId), 'the supervisor\'s review');
  await settle();
  assert.equal(suggestions().length, 0, 'not while the supervisor reviews');
  agents.find(agent => agent !== main && agent.turnId)!.finish('No findings.');
  await until(() => suggestions().length === 1, 'the suggestion after the review');
});

test('below half the threshold, or with no window, nothing is suggested and the boundary is spent', async t => {
  const { root, runtime, main, suggestions, idle } = await open(t);
  // No usage reported: the fill is unknown.
  await closeOne(root, main, 'Unknown fill');
  main.finish('ok');
  await idle();
  await settle();
  assert.equal(suggestions().length, 0, 'unknown fill');

  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'More' }] });
  await until(() => main.started.length === 2);
  main.usage(30_000);
  await closeOne(root, main, 'Low fill');
  main.finish('ok');
  await idle();
  await settle();
  assert.equal(suggestions().length, 0, '30% is below 35%');

  // No task boundary in this turn: a fuller context alone does not suggest.
  await runtime.prompt('root', { clientMessageId: 'm3', delivery: 'auto', content: [{ type: 'text', text: 'Chat' }] });
  await until(() => main.started.length === 3);
  main.usage(60_000);
  main.finish('ok');
  await idle();
  await settle();
  assert.equal(suggestions().length, 0, 'the spent boundary does not come back');
});

test('not while an assignment runs: the boundary waits for the tree to drain; a task in review suggests it in Vietnamese', async t => {
  const { root, agents, main, log, suggestions } = await open(t, { language: 'vi' });
  const task = await createTask(root, { title: 'Review the lexer' }, 'user');
  const delegated = await main.call('alp_delegate', { agent: 'peer', task: 'Review the lexer', taskId: task.id, mode: 'read-only', wait: false });
  assert.equal(delegated.status, 'running', JSON.stringify(delegated));
  await until(() => agents.length > 1 && agents[1].turnId, 'the peer\'s turn');
  const peer = agents[1];
  main.usage(50_000);
  await closeOne(root, main, 'An earlier task');
  main.finish('waiting for the peer');
  await settle();
  assert.equal(suggestions().length, 0, 'an assignment runs: a fresh conversation would lose it');

  await peer.call('alp_handoff', { outcome: 'complete', summary: 'Lexer reviewed' });
  peer.finish('done');
  // Its result wakes main; at the end of that turn the tree is idle.
  await until(() => main.started.length === 2, 'main woken by the result');
  await settle();
  assert.equal(suggestions().length, 0, 'not while main reads the result');
  main.finish('noted');
  await until(() => suggestions().length === 1, 'the suggestion once the tree drained');
  assert.match(suggestions()[0], new RegExp(`^Task ${task.id} vừa chuyển sang review và không còn việc nào đang chạy; context của main đã đầy khoảng 50%\\..*alp compact root\\. ALP không tự compact\\.$`));
  assert.equal((await getTask(root, task.id)).status, 'review');
  assert.equal((await log('compact.suggested'))[0].status, 'review');
  assert.deepEqual(await log('compact.started'), []);
});

test('the compaction the suggestion leads to keeps assignments, mail, gates, worktrees and the user\'s decisions', async t => {
  const { root, runtime, agents, events, log, suggestions, idle, main } = await open(t, { fresh: true, repo: true });
  // A decided and an open human gate: the user's decision, and one still waiting for them.
  const decided = await createTask(root, { title: 'Pick the format' }, 'user');
  await addGate(root, decided.id, { kind: 'human', note: 'JSON or YAML?', options: ['JSON', 'YAML'] }, 'main');
  const waiting = await createTask(root, { title: 'Release' }, 'user');
  await addGate(root, waiting.id, { kind: 'human', note: 'Release now?' }, 'main');
  await runtime.syncGates!(root);
  await until(() => runtime.questions().some(question => question.id === `gate-${decided.id}-g1`) && runtime.questions().some(question => question.id === `gate-${waiting.id}-g1`), 'both gate cards');
  await runtime.answer(`gate-${decided.id}-g1`, { text: 'YAML' });

  // A worktree assignment on a task: its change stays unmerged, and its task goes to review.
  const work = await createTask(root, { title: 'Write the parser' }, 'user');
  const delegated = await main.call('alp_delegate', { agent: 'peer', task: 'Write parser.txt', taskId: work.id, mode: 'workspace-write', isolation: 'worktree', wait: false });
  assert.equal(delegated.status, 'running', JSON.stringify(delegated));
  const assignmentId = delegated.assignmentId ?? delegated.sessionId;
  await until(() => agents.length > 1 && agents[1].turnId, 'the peer\'s turn');
  const peer = agents[1];
  const peerCwd = peer.config?.cwd as string;
  assert.ok(peerCwd?.startsWith(path.join(root, '..', 'worktrees')), `${peerCwd} is a worktree`);
  await writeFile(path.join(peerCwd, 'parser.txt'), 'parse\n');
  main.usage(50_000);
  main.finish('waiting');
  await peer.call('alp_handoff', { outcome: 'complete', summary: 'parser.txt written' });
  peer.finish('done');
  // Main takes the result and the gate decision; then the tree is idle.
  const takeTurns = async () => {
    let finished = main.started.length > 1 ? 0 : 1;
    await until(() => { if (main.turnId && main.started.length > finished) { finished = main.started.length; main.finish('noted'); } return suggestions().length === 1; }, 'the suggestion');
  };
  await takeTurns();
  assert.equal((await getTask(root, work.id)).status, 'review');
  assert.deepEqual(await log('compact.started'), [], 'suggested, not started');

  // The user compacts; it starts a fresh conversation. Words the user writes meanwhile wait for it.
  await idle();
  assert.deepEqual(runtime.compact!('root'), { status: 'started' });
  await until(() => main.started.some(call => promptText(call).includes('ALP compact checkpoint')), 'the checkpoint turn');
  await runtime.prompt('root', { clientMessageId: 'held', delivery: 'auto', content: [{ type: 'text', text: 'Then merge it' }] });
  main.finish(CHECKPOINT);
  await until(async () => (await log('compact')).length === 1, 'the compaction');
  assert.equal((await log('compact'))[0].via, 'fresh');
  const fresh = agents.at(-1)!;
  assert.notEqual(fresh, main);
  assert.ok(promptText(fresh.started[0]).includes(CHECKPOINT));

  // Mail: the user's held words reach the new conversation, after its seed turn.
  await until(() => fresh.turnId, 'the seed turn');
  fresh.finish('carrying on');
  await until(() => fresh.calls.some(call => (call.method === 'turn/start' || call.method === 'turn/steer') && promptText(call).includes('Then merge it')), 'the held message');
  // Gates and the user's decision: as they were.
  const gate = (await getTask(root, decided.id)).gates[0];
  assert.equal(gate.resolved?.choice, 'YAML');
  assert.equal(gate.resolved?.by, 'user');
  assert.ok(runtime.questions().some(question => question.id === `gate-${waiting.id}-g1`), 'the open gate card is still there');
  assert.equal((await getTask(root, waiting.id)).gates[0].resolved, undefined);
  // Assignments and worktrees: the task is in review, and its worktree change still merges.
  assert.equal((await getTask(root, work.id)).status, 'review');
  assert.ok(existsSync(path.join(peerCwd, 'parser.txt')), 'the worktree is kept');
  const merged = await fresh.call('alp_merge', { assignmentId });
  assert.ok(!merged.error, JSON.stringify(merged));
  assert.equal(await readFile(path.join(root, 'parser.txt'), 'utf8'), 'parse\n');
  assert.ok(!events.some(event => event.type === 'item' && event.item.kind === 'notice' && event.item.level === 'warning' && /compact/i.test(event.item.text)), 'no compaction warning');
});
