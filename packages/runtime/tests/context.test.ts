import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initProject } from '@anhlp/alp-core/init';
import { validateAgentConfig } from '@anhlp/alp-core/validation';
import { ClaudeTransport, createAlpRuntime } from '@anhlp/alp-runtime';
import { fakeTransport, until } from '../../../test/support/fake-agent.ts';
import type { FakeAgent } from '../../../test/support/fake-agent.ts';
import { teardown } from '../../../test/support/teardown.ts';
import { receivedFrom, remember, renderReceived, RECEIVED_ITEM_CHARS } from '../src/sessions/lifecycle/received.ts';
import type { TestContext } from 'node:test';

// `any`: event envelopes and the transport's notifications are JSON of every shape; the tests read their fields.
type Json = any;
/** ClaudeTransport's public members, and the private ones these tests drive: the SDK message handler, the turn, the SDK query and the context measure. */
type ClaudeInternals = Omit<ClaudeTransport, never> & { handle(message: Json): void, activeTurn?: string, query: Json, measureContext(): Promise<void> };

async function project(t: TestContext) {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-context-'));
  defer(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const root = path.join(directory, 'project');
  await initProject(root);
  return { directory, root, runs: path.join(directory, 'runs') };
}

const logOf = (runs: string) => async (event: string) => (await readFile(path.join(runs, 'root.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.event === event);

test('an assignment hears once that its context nears compaction, with no push to hand off, and gets its brief again after it', async t => {
  const defer = teardown(t);
  const { directory, root, runs } = await project(t);
  const runtimes: FakeAgent[] = [];
  const events: Json[] = [];
  const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home'), runLogDir: runs });
  defer(() => runtime.shutdown());
  runtime.onEvent(envelope => events.push([envelope.sessionId, envelope.event]));
  await runtime.open('root', { cwd: root });
  await runtime.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const main = runtimes[0];
  const { assignmentId } = await main.call('alp_delegate', { agent: 'peer', task: 'Long work on the parser', wait: false });
  const peer = runtimes[1];
  await until(() => peer.started.length === 1);

  // The window is 100k and the runtime does not say where it compacts: at 90% of it, 90k.
  peer.usage(30_000);
  peer.usage(60_000);
  peer.usage(80_000);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(peer.steered, []);
  peer.usage(82_000);
  await until(() => peer.steered.length === 1, 'the advisory');
  assert.match(peer.steered[0], /Your context holds about 82k tokens; the runtime compacts it at about 90k and keeps going\. No handoff is needed for that: keep working\./);
  assert.doesNotMatch(peer.steered[0], /alp_handoff/);
  peer.usage(88_000);

  // The compaction: shown as it runs and when done, logged, and the brief comes back.
  peer.compact(89_000, 12_000);
  await until(() => peer.steered.length === 2, 'what ALP holds after the compaction');
  assert.match(peer.steered[1], /Your context was just compacted\.[\s\S]*Your assignment from main, as it was given:\nLong work on the parser/);
  const log = logOf(runs);
  await until(async () => (await log('compacted')).length === 1, 'the compaction in the run log');
  assert.deepEqual((await log('compacted')).map(entry => [entry.agent, entry.trigger, entry.preTokens, entry.postTokens]), [['peer', 'auto', 89_000, 12_000]]);
  assert.deepEqual((await log('context')).map(entry => [entry.agent, entry.tokens, entry.compactAt, entry.level]), [['peer', 82_000, 90_000, 'soon']]);
  const shown = events.filter(([id, event]) => id === assignmentId && event.type === 'item' && event.item.kind === 'compaction').map(([, event]) => event.item.status);
  assert.deepEqual(shown, ['running', 'completed']);

  // A compaction empties the context, so the advisory may come again, against where the runtime says it compacts.
  peer.usage(185_000, 1_000_000, 200_000);
  await until(() => peer.steered.length === 3, 'the advisory after the compaction');
  assert.match(peer.steered[2], /about 185k tokens; the runtime compacts it at about 200k/);
  assert.equal(peer.steered.length, 3);

  // A failed compaction is logged and changes nothing else.
  peer.compact(0, 0, { failed: true });
  await until(async () => (await log('compacted')).length === 2, 'the failed compaction');
  assert.equal((await log('compacted'))[1].failed, true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(peer.steered.length, 3);
});

/** The restore note's section of steers and answers (t-55bb.3), up to the next section. */
/** The restore note's section of steers and answers: it ends where the next part of the note starts, not at a blank line in a message. */
const receivedSection = (note: string) =>
  note.match(/The steers and answers you received after the brief[\s\S]*?(?=\n\n(?:Your assignments still open:|Finished worktree changes|Waiting for the user|The checkpoint you wrote|Carry on where you were)|$)/)?.[0];

test('after a compaction an assignment gets the steers and answers it received after its brief, in order, and they survive an alpd restart', async t => {
  const defer = teardown(t);
  const { directory, root, runs } = await project(t);
  const runtimes: FakeAgent[] = [];
  const options = { supervisor: false, libraryDir: path.join(directory, 'home'), runLogDir: runs, liveFile: path.join(directory, 'live.json') };
  const first = createAlpRuntime({ ...options, transport: fakeTransport(runtimes) });
  defer(() => first.shutdown());
  await first.open('root', { cwd: root, persist: true });
  await first.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const main = runtimes[0];
  const { assignmentId } = await main.call('alp_delegate', { agent: 'peer', task: 'Long work on the parser', wait: false });
  const peer = runtimes[1];
  await until(() => peer.started.length === 1);

  await main.call('alp_send', { to: assignmentId, kind: 'steer', body: 'Use the streaming tokenizer, not the regex one.\n\nKeep the regex one behind a flag.' });
  await main.call('alp_send', { to: assignmentId, kind: 'note', body: 'FYI the CI is slow today.' });
  const asked = peer.call('alp_ask', { question: 'Which output format?' });
  await until(() => main.steered.some(text => /question from peer/.test(text)), 'the question reaches main');
  const replyTo = main.steered.find(text => /question from peer/.test(text))!.match(/\[(#\d+)\] question from peer/)![1];
  await main.call('alp_send', { to: assignmentId, kind: 'answer', replyTo, body: 'JSON lines.' });
  assert.equal((await asked).answer, 'JSON lines.');

  const steers = peer.steered.length;
  peer.compact(89_000, 12_000);
  await until(() => peer.steered.length === steers + 1, 'what ALP holds after the compaction');
  const note = peer.steered.at(-1)!;
  assert.match(note, /Your assignment from main, as it was given:\nLong work on the parser/);
  const section = receivedSection(note);
  assert.ok(section, note);
  assert.match(section, /- steer from main at [\d:]+Z:\nUse the streaming tokenizer, not the regex one\.\n\nKeep the regex one behind a flag\.\n- answer from main at [\d:]+Z:\nJSON lines\.$/);
  assert.doesNotMatch(note, /CI is slow/, 'a note is information, not an instruction');
  assert.ok(note.indexOf('as it was given') < note.indexOf('The steers and answers'), note);

  // alpd restarts while the peer works: the next one still holds what the peer was told.
  const { runtime: runtimeKind, model } = first.snapshot('root')!;
  await first.shutdown();
  const live = JSON.parse(await readFile(options.liveFile, 'utf8'));
  assert.deepEqual(live.find((entry: Json) => entry.assignmentId === assignmentId).received.map((item: Json) => [item.kind, item.from, item.body]),
    [['steer', 'main', 'Use the streaming tokenizer, not the regex one.\n\nKeep the regex one behind a flag.'], ['answer', 'main', 'JSON lines.']]);
  // A corrupt live book: a time past what a Date holds would make the note throw; recovery drops that item.
  const entry = live.find((item: Json) => item.assignmentId === assignmentId);
  entry.received.push({ kind: 'steer', from: 'main', body: 'Out of range', at: 1e20 }, { kind: 'steer', from: 'main', body: 'Not a time', at: 'soon' });
  await writeFile(options.liveFile, JSON.stringify(live));
  const next: FakeAgent[] = [];
  const runtime = createAlpRuntime({ ...options, transport: fakeTransport(next) });
  defer(() => runtime.shutdown());
  await runtime.open('root', { cwd: root, persist: true, restore: { agent: 'main', threadId: main.threadId, runtime: runtimeKind, model } });
  const outcomes = await runtime.recover('root');
  assert.deepEqual(outcomes.map(outcome => [outcome.assignmentId, outcome.outcome]), [[assignmentId, 'resumed']]);
  const peerAgain = next.find(agent => agent.threadId === peer.threadId)!;
  await until(() => peerAgain.turnId, 'the peer continues');
  const before = peerAgain.steered.length;
  peerAgain.compact(90_000, 11_000);
  await until(() => peerAgain.steered.length === before + 1, 'the note after the restart');
  assert.equal(receivedSection(peerAgain.steered.at(-1)!), section);
  assert.doesNotMatch(peerAgain.steered.at(-1)!, /Out of range|Not a time/);
});

test('a received message read back from the live book never breaks the note, and a cut keeps surrogate pairs whole', () => {
  const read = receivedFrom([
    { kind: 'steer', from: 'main', body: 'kept', at: 0 },
    { kind: 'steer', from: 'main', body: 'too late', at: 1e20 },
    { kind: 'answer', from: 'main', body: 'not finite', at: Number.NaN },
    { kind: 'note', from: 'main', body: 'a note', at: 0 },
  ]);
  assert.deepEqual(read?.map(item => item.body), ['kept']);
  // A message held in memory with a bad time still renders.
  assert.match(renderReceived([{ kind: 'steer', from: 'main', body: 'odd', at: 1e20 }])!, /at an unknown time:\nodd/);
  // The cut would fall between the halves of an emoji: the whole emoji goes.
  const [item] = remember(undefined, { kind: 'steer', from: 'main', body: `${'x'.repeat(RECEIVED_ITEM_CHARS - 2)}😀😀`, at: 0 });
  assert.equal(item.body, `${'x'.repeat(RECEIVED_ITEM_CHARS - 2)}…`);
  assert.doesNotMatch(item.body, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('the steers an assignment gets back after a compaction stay within their bound, newest kept', async t => {
  const defer = teardown(t);
  const { directory, root, runs } = await project(t);
  const runtimes: FakeAgent[] = [];
  const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home'), runLogDir: runs });
  defer(() => runtime.shutdown());
  await runtime.open('root', { cwd: root });
  await runtime.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const main = runtimes[0];
  const { assignmentId } = await main.call('alp_delegate', { agent: 'peer', task: 'Long work on the parser', wait: false });
  const peer = runtimes[1];
  await until(() => peer.started.length === 1);
  // 25 long steers, each past the per-message cut: far more than the 6000-character section holds.
  for (let index = 1; index <= 25; index++) {
    await main.call('alp_send', { to: assignmentId, kind: 'steer', body: `steer ${String(index).padStart(2, '0')} ${'x'.repeat(3000)}` });
  }
  const steers = peer.steered.length;
  peer.compact(89_000, 12_000);
  await until(() => peer.steered.length === steers + 1, 'what ALP holds after the compaction');
  const section = receivedSection(peer.steered.at(-1)!)!;
  assert.ok(section.length <= 6000, `section is ${section.length} characters`);
  assert.match(section, /steer 25 x+…\n\(\d+ earlier ones left out\)$/);
  assert.doesNotMatch(section, /steer 21 /, 'older steers make room for newer ones');
  // Each kept message is cut to 1500 characters.
  const kept = [...section.matchAll(/steer \d\d x+…/g)].map(match => match[0]);
  assert.ok(kept.length >= 2 && kept.every(text => text.length === 1500), kept.map(text => text.length).join(','));
});

test('main is told between turns without a turn, and after a compaction gets its open assignments and tasks again', async t => {
  const defer = teardown(t);
  const { directory, root, runs } = await project(t);
  const runtimes: FakeAgent[] = [];
  const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home'), runLogDir: runs });
  defer(() => runtime.shutdown());
  await runtime.open('root', { cwd: root });
  await runtime.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const main = runtimes[0];
  await main.call('alp_task', { action: 'create', title: 'Write the parser' });
  const { assignmentId } = await main.call('alp_delegate', { agent: 'peer', task: 'Write the parser', wait: false });
  await until(() => runtimes[1]?.started.length === 1);

  main.compact(170_000, 14_000);
  await until(() => main.steered.length === 1, 'what ALP holds after the compaction');
  assert.match(main.steered[0], new RegExp(`Your assignments still open:\\n- ${assignmentId}: peer, running for`));
  assert.match(main.steered[0], /Write the parser/);
  assert.doesNotMatch(main.steered[0], /Your assignment from/);

  main.finish('waiting');
  await until(() => !runtime.snapshot('root')!.activeTurnId);
  main.usage(82_000);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(main.started.length, 1);
  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'Next' }] });
  assert.match(main.started[1].params.input.at(-1).text, /holds about 82k tokens[\s\S]*pinned with alp_pin/);
});

test('an agent\'s context setting reaches the runtime that compacts: a window for Claude, a compaction limit for Codex', async t => {
  const { directory, root } = await project(t);
  const agents = path.join(root, '.alp', 'agents');
  await mkdir(path.join(agents, 'main'), { recursive: true });
  await writeFile(path.join(agents, 'main', 'AGENT.md'), 'You are main.\n');
  await writeFile(path.join(agents, 'main', 'agent.json'), JSON.stringify({ context: 400_000 }));
  for (const [model, expected] of [['claude:claude-opus-5-5', { context: 400_000 }], ['codex:gpt-5.6-sol', { config: { model_auto_compact_token_limit: 360_000 } }]] as [string, object][]) {
    const runtimes: FakeAgent[] = [];
    const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home') });
    await runtime.open(model, { cwd: root, model });
    const config = runtimes[0].config;
    await runtime.shutdown();
    assert.deepEqual({ ...(config.context ? { context: config.context } : {}), ...(config.config ? { config: config.config } : {}) }, expected, model);
  }

  assert.throws(() => validateAgentConfig({ context: 50_000 }, 'agent.json'), /context must be "auto" or a number of tokens from 100000 to 1000000/);
  assert.throws(() => validateAgentConfig({ context: '400k' }, 'agent.json'), /context must be/);
  validateAgentConfig({ context: 'auto' }, 'agent.json');
  validateAgentConfig({ context: 1_000_000 }, 'agent.json');
});

test('agent.json autocompact overrides legacy context and reaches each native runtime', async t => {
  const { directory, root } = await project(t);
  const main = path.join(root, '.alp', 'agents', 'main');
  await mkdir(main, { recursive: true });
  await writeFile(path.join(main, 'AGENT.md'), 'You are main.\n');
  await writeFile(path.join(main, 'agent.json'), JSON.stringify({ context: 400000, autocompact: 200000 }));
  for (const model of ['claude:claude-opus-5-5', 'codex:gpt-6.1-sol']) {
    const agents: FakeAgent[] = [];
    const runtime = createAlpRuntime({ transport: fakeTransport(agents), supervisor: false, libraryDir: path.join(directory, 'home') });
    try {
      await runtime.open('root', { cwd: root, model });
      assert.equal(model.startsWith('claude:') ? agents[0].config.context : agents[0].config.config.model_auto_compact_token_limit, 200000);
    } finally { await runtime.shutdown(); }
  }
  validateAgentConfig({ autocompact: 'auto' }, 'agent.json');
  assert.throws(() => validateAgentConfig({ autocompact: '200k' }, 'agent.json'), /autocompact/);
});

test('Claude reports the window and compaction point it resolved, and no guessed window before', async () => {
  const transport = new ClaudeTransport(process.execPath, tmpdir(), process.env) as unknown as ClaudeInternals;
  const seen: Json[] = [];
  transport.onNotification((method, params) => method === 'thread/tokenUsage/updated' && seen.push(params.tokenUsage));
  transport.activeTurn = 'turn-1';
  const assistant = (usage: object) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${seen.length}`, content: [], usage } });
  transport.handle({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' });
  transport.handle(assistant({ input_tokens: 1000, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 4000, output_tokens: 5000 }));
  transport.handle({ type: 'result', subtype: 'success', is_error: false, modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } } });
  transport.handle(assistant({ input_tokens: 10, output_tokens: 10 }));
  // Sub-agent messages are not the session's own context.
  transport.handle({ ...assistant({ input_tokens: 500_000, output_tokens: 1 }), parent_tool_use_id: 'tool-1' });
  assert.deepEqual(seen.filter(usage => usage.last).map(usage => [usage.last.totalTokens, usage.modelContextWindow, usage.autoCompactTokens]), [[100_000, null, undefined], [20, 1_000_000, undefined]]);
  // The result says the window before its turn ends (t-55bb.1), so the first turn's turn.usage has a fill.
  assert.deepEqual(seen[1], { modelContextWindow: 1_000_000 });

  // What getContextUsage says wins over a result's window: the setting may make it smaller.
  transport.query = { getContextUsage: async () => ({ rawMaxTokens: 400_000, maxTokens: 400_000, autoCompactThreshold: 367_000, isAutoCompactEnabled: true }) };
  await transport.measureContext();
  transport.handle({ type: 'result', subtype: 'success', is_error: false, modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } } });
  transport.handle(assistant({ input_tokens: 10, output_tokens: 10 }));
  assert.deepEqual(seen.at(-1).modelContextWindow, 400_000);
  assert.equal(seen.at(-1).autoCompactTokens, 367_000);
});

// t-55bb.1 review: modelUsage lists every model the query called; only the session model's entry is its window.
test('Claude takes the window of the session\'s own model from a result, never a subagent\'s or the largest', async () => {
  const windows = async (setup: (transport: ClaudeInternals) => Promise<void> | void, modelUsage: Json) => {
    const transport = new ClaudeTransport(process.execPath, tmpdir(), process.env) as unknown as ClaudeInternals;
    const seen: Json[] = [];
    transport.onNotification((method, params) => method === 'thread/tokenUsage/updated' && seen.push(params.tokenUsage));
    transport.activeTurn = 'turn-1';
    await setup(transport);
    transport.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, modelUsage });
    return seen.at(-1).modelContextWindow;
  };
  const both = { 'claude-haiku-5-5': { contextWindow: 200_000 }, 'claude-opus-5-5[1m]': { contextWindow: 1_000_000 } };
  // A haiku session whose query also ran a larger subagent model: haiku's entry, not the max.
  assert.equal(await windows(t => t.handle({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }), both), 200_000);
  // A suffixed key, or an entry priced as the model, still matches it.
  assert.equal(await windows(t => t.handle({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }), both), 1_000_000);
  assert.equal(await windows(t => t.handle({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }), { 'us.anthropic.claude-haiku-5-5': { contextWindow: 200_000, canonicalModel: 'claude-haiku-5-5' }, 'claude-opus-5-5': { contextWindow: 1_000_000 } }), 200_000);
  // No entry for the session's model: no window, so turn.usage has no fill.
  assert.equal(await windows(t => t.handle({ type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' }), both), undefined);
  assert.equal(await windows(() => {}, both), undefined);
  // A measured window stays even with auto-compact off, when Claude gives no compaction point.
  assert.equal(await windows(async t => {
    t.handle({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5' });
    t.query = { getContextUsage: async () => ({ rawMaxTokens: 150_000, maxTokens: 150_000, autoCompactThreshold: 140_000, isAutoCompactEnabled: false }) };
    await t.measureContext();
  }, { 'claude-haiku-5-5': { contextWindow: 200_000 } }), 150_000);
});

test('Claude leaves a token count it did not send absent, never a 0', () => {
  const transport = new ClaudeTransport(process.execPath, tmpdir(), process.env) as unknown as ClaudeInternals;
  const seen: Json[] = [];
  transport.onNotification((method, params) => method === 'thread/tokenUsage/updated' && seen.push(params.tokenUsage.last));
  transport.activeTurn = 'turn-1';
  const assistant = (usage: object) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${seen.length}`, content: [], usage } });
  // No cache counts: no cached count, and the context is the input and output.
  transport.handle(assistant({ input_tokens: 10, output_tokens: 5 }));
  // No output count: what the context holds is unknown.
  transport.handle(assistant({ input_tokens: 10, cache_read_input_tokens: 300 }));
  // No count at all: no report.
  transport.handle(assistant({}));
  assert.deepEqual(seen, [{ totalTokens: 15, inputTokens: 10, outputTokens: 5 }, { inputTokens: 10, cachedInputTokens: 300 }]);
});

// t-7679.12: each token report becomes the session's usage, sent as a usage event and kept in its snapshot.
test('a token report becomes the session\'s usage: sent when it changes and kept in the snapshot', async t => {
  const defer = teardown(t);
  const { directory, root } = await project(t);
  const runtimes: FakeAgent[] = [];
  const usages: [string, Json][] = [];
  const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home') });
  defer(() => runtime.shutdown());
  runtime.onEvent(envelope => envelope.event.type === 'usage' && usages.push([envelope.sessionId, envelope.event.usage]));
  await runtime.open('root', { cwd: root });
  assert.equal(runtime.snapshot('root')!.usage, undefined);
  await runtime.prompt('root', { clientMessageId: 'm1', delivery: 'auto', content: [{ type: 'text', text: 'Go' }] });
  const main = runtimes[0];
  // As Codex reports it: the latest call's breakdown and the model's window.
  main.usage(42_000, 258_400, undefined, { inputTokens: 41_000, cachedInputTokens: 30_000, outputTokens: 1000, reasoningOutputTokens: 200 });
  main.usage(42_000, 258_400, undefined, { inputTokens: 41_000, cachedInputTokens: 30_000, outputTokens: 1000, reasoningOutputTokens: 200 });
  await until(() => usages.length === 1, 'the usage');
  const first = { contextWindowUsedTokens: 42_000, contextWindowMaxTokens: 258_400, inputTokens: 41_000, cachedInputTokens: 30_000, outputTokens: 1000 };
  assert.deepEqual(usages[0], ['root', first]);
  assert.deepEqual(runtime.snapshot('root')!.usage, first);
  // A report without the window (Claude before it said one) keeps the one known; bad numbers are dropped.
  main.notification!('thread/tokenUsage/updated', { threadId: main.threadId, turnId: main.turnId, tokenUsage: { last: { totalTokens: 50_000, inputTokens: -1, outputTokens: 1.5 }, modelContextWindow: null } });
  await until(() => usages.length === 2, 'the second usage');
  assert.deepEqual(usages[1][1], { ...first, contextWindowUsedTokens: 50_000 });
  // A cost alone, as Claude's result says it.
  main.notification!('thread/tokenUsage/updated', { threadId: main.threadId, turnId: main.turnId, tokenUsage: { totalCostUsd: 0.42 } });
  await until(() => usages.length === 3, 'the cost');
  assert.deepEqual(usages[2][1], { ...first, contextWindowUsedTokens: 50_000, totalCostUsd: 0.42 });
  // A later response's counts replace the earlier ones together: no cached count of an earlier response stays.
  main.notification!('thread/tokenUsage/updated', { threadId: main.threadId, turnId: main.turnId, tokenUsage: { last: { totalTokens: 51_000, inputTokens: 900, outputTokens: 100 } } });
  await until(() => usages.length === 4, 'the later response');
  assert.deepEqual(usages[3][1], { contextWindowUsedTokens: 51_000, contextWindowMaxTokens: 258_400, inputTokens: 900, outputTokens: 100, totalCostUsd: 0.42 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(usages.length, 4);
});

test('Claude reports the session\'s cost from its result, before the turn ends', () => {
  const transport = new ClaudeTransport(process.execPath, tmpdir(), process.env) as unknown as ClaudeInternals;
  const seen: Json[] = [];
  transport.onNotification((method, params) => (method === 'thread/tokenUsage/updated' || method === 'turn/completed') && seen.push([method, params.tokenUsage ?? params.turn.status]));
  transport.activeTurn = 'turn-1';
  transport.handle({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [], usage: { input_tokens: 10, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0, output_tokens: 30 } } });
  transport.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.0123, modelUsage: {} });
  assert.deepEqual(seen, [
    ['thread/tokenUsage/updated', { last: { totalTokens: 2040, inputTokens: 10, cachedInputTokens: 2000, outputTokens: 30 }, total: { totalTokens: 2040, inputTokens: 10, cachedInputTokens: 2000, outputTokens: 30 }, modelContextWindow: null }],
    ['thread/tokenUsage/updated', { totalCostUsd: 0.0123 }],
    ['turn/completed', 'completed'],
  ]);
});

test('Claude reports a compaction as Codex does, from its start to its boundary', () => {
  const transport = new ClaudeTransport(process.execPath, tmpdir(), process.env) as unknown as ClaudeInternals;
  const seen: Json[] = [];
  transport.onNotification((method, params) => params.item?.type === 'contextCompaction' && seen.push([method, params.item]));
  transport.activeTurn = 'turn-1';
  transport.handle({ type: 'system', subtype: 'status', status: 'compacting' });
  transport.handle({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 170_552, post_tokens: 14_738 } });
  transport.handle({ type: 'system', subtype: 'status', status: 'compacting' });
  transport.handle({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'prompt too long' });
  assert.deepEqual(seen.map(([method, item]) => [method, item.status ?? null, item.preTokens ?? null, item.postTokens ?? null]),
    [['item/started', null, null, null], ['item/completed', 'completed', 170_552, 14_738], ['item/started', null, null, null], ['item/completed', 'failed', null, null]]);
  assert.equal(seen[0][1].id, seen[1][1].id);
  assert.equal(seen[2][1].id, seen[3][1].id);
  assert.notEqual(seen[0][1].id, seen[2][1].id);
});
