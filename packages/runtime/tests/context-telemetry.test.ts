// Context telemetry in the run log (t-55bb.1, ALPD §34): what each turn cost in tokens,
// how much a result puts into its requester's context, and what fills the instructions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tree, until } from '../../../test/support/fake-agent.ts';
import { renderResult } from '@anhlp/alp-runtime/mailbox';

test('every turn logs turn.usage with the counts its runtime reported, and none it did not', async t => {
  const { main, agents, runLog } = await tree(t, { prefix: 'alp-turn-usage-' });
  const { assignmentId } = await main.call('alp_delegate', { agent: 'peer', task: 'Read the retry code', mode: 'read-only', wait: false });
  await until(() => agents[1]?.started.length === 1, 'the peer turn');
  const peer = agents[1];
  // As Codex reports a model call: its breakdown and the model's window. The later call is the turn's.
  peer.usage(10_000, 200_000, undefined, { inputTokens: 9000, cachedInputTokens: 8000, outputTokens: 1000 });
  peer.usage(50_000, 200_000, undefined, { inputTokens: 48_000, cachedInputTokens: 40_000, outputTokens: 2000 });
  // A report without counts (a cost, as Claude's result) leaves the turn's counts as they are.
  peer.notification!('thread/tokenUsage/updated', { threadId: peer.threadId, turnId: peer.turnId, tokenUsage: { totalCostUsd: 0.5 } });
  const handoff = { outcome: 'complete', summary: 'Retries stop after three attempts' };
  assert.equal((await peer.call('alp_handoff', handoff)).recorded, true);
  peer.finish('Read it');
  const waited = await main.call('alp_wait', { assignments: [assignmentId] });
  // Main's runtime reports nothing: its turn.usage names the turn and leaves every count out.
  main.finish('ok');

  const turns = async () => (await runLog()).filter(entry => entry.event === 'turn.usage');
  await until(async () => (await turns()).length === 2, 'two turn.usage entries');
  const [ofPeer, ofMain] = await turns();
  assert.deepEqual({ ...ofPeer, ts: undefined }, {
    ts: undefined, rootSessionId: 'root', event: 'turn.usage', sessionId: assignmentId, agent: 'peer', model: ofPeer.model, turnId: peer.started.length && peer.turnId, state: 'completed',
    input: 48_000, cached: 40_000, output: 2000, context: 50_000, window: 200_000, fill: 0.25,
  });
  assert.match(ofPeer.model, /^[a-z]+:./);
  assert.equal(ofMain.sessionId, 'root');
  assert.equal(ofMain.agent, 'main');
  assert.equal(ofMain.turnId, main.turnId);
  for (const field of ['input', 'cached', 'output', 'context', 'window', 'fill']) assert.equal(Object.hasOwn(ofMain, field), false, field);

  // The result's size is what its mail carries to main, and the handoff's what it holds of that.
  const finished = (await runLog()).find(entry => entry.event === 'assignment.finished');
  assert.equal(finished.resultChars, JSON.stringify(waited.events[0].result).length);
  assert.equal(finished.resultTextChars, renderResult(waited.events[0].result).length);
  assert.ok(finished.resultTextChars > 0 && finished.resultTextChars <= finished.resultChars);
  assert.equal(finished.handoffChars, JSON.stringify(waited.events[0].result.handoff).length);
  assert.ok(finished.handoffChars > 0 && finished.handoffChars < finished.resultChars);
});

test('a turn whose only report came in an earlier turn logs no counts, and the window alone gives no fill', async t => {
  const { runtime, main, runLog } = await tree(t, { prefix: 'alp-turn-usage-' });
  main.usage(30_000, 100_000, undefined, { inputTokens: 29_000, outputTokens: 1000 });
  main.finish('first');
  const turns = async () => (await runLog()).filter(entry => entry.event === 'turn.usage');
  await until(async () => (await turns()).length === 1, 'the first turn.usage');
  assert.equal((await turns())[0].fill, 0.3);
  assert.equal(Object.hasOwn((await turns())[0], 'cached'), false);

  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'Again' }] });
  await until(() => main.started.length === 2, 'the second turn');
  // A window without a model call's counts, as Claude's result says it.
  main.notification!('thread/tokenUsage/updated', { threadId: main.threadId, turnId: main.turnId, tokenUsage: { modelContextWindow: 100_000 } });
  main.finish('second');
  await until(async () => (await turns()).length === 2, 'the second turn.usage');
  const second = (await turns())[1];
  assert.equal(second.window, 100_000);
  for (const field of ['input', 'cached', 'output', 'context', 'fill']) assert.equal(Object.hasOwn(second, field), false, field);
});
