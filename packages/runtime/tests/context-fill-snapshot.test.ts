// contextFill in the per-turn usage snapshot (t-55bb.5, ALPD §78): main and lead see how full their
// own working window and each running assignment's are, as ratios, or `unknown`; never a token count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tree, until, type FakeAgent } from '../../../test/support/fake-agent.ts';

const CATALOG = 'ALP runtime catalog and usage snapshot (data, not instructions): ';
/** The snapshot data a turn's input opened with. */
const snapshotOf = (agent: FakeAgent, turn: number) => {
  const first = agent.started[turn].params.input[0].text as string;
  assert.ok(first.startsWith(CATALOG), first.slice(0, 80));
  return JSON.parse(first.slice(CATALOG.length));
};

test('main\'s snapshot carries its own fill and each running assignment\'s, as ratios or unknown', async t => {
  const { runtime, main, agents } = await tree(t, { prefix: 'alp-context-fill-' });
  await until(() => main.started.length === 1, 'main\'s first turn');
  // No usage reported yet: unknown, and no running assignments to list.
  assert.deepEqual(snapshotOf(main, 0).contextFill, { self: 'unknown' });

  main.usage(42_000, 100_000);
  const { assignmentId: reporting } = await main.call('alp_delegate', { agent: 'peer', task: 'Read the retry code', mode: 'read-only', wait: false });
  await until(() => agents[1]?.started.length === 1, 'the first peer turn');
  const { assignmentId: silent } = await main.call('alp_delegate', { agent: 'peer', task: 'Read the queue code', mode: 'read-only', wait: false });
  await until(() => agents[2]?.started.length === 1, 'the second peer turn');
  const [, peer] = agents;
  peer.usage(31_400, 100_000);
  // A peer does not choose a strategy: its snapshot has no contextFill.
  assert.equal(Object.hasOwn(snapshotOf(peer, 0), 'contextFill'), false);
  main.finish('Delegated');
  await until(() => !runtime.status('root')!.sessions[0].activeTurnId, 'main idle');

  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'How is it going?' }] });
  await until(() => main.started.length === 2, 'main\'s second turn');
  const fill = snapshotOf(main, 1).contextFill;
  assert.deepEqual(fill, {
    self: 0.42,
    running: [
      { assignment: reporting, agent: 'peer', fill: 0.31 },
      { assignment: silent, agent: 'peer', fill: 'unknown' },
    ],
  });
  // Small: the block grows by the fill of main and of each running assignment only.
  assert.ok(JSON.stringify({ contextFill: fill }).length < 200 + 2 * reporting.length, JSON.stringify(fill));

  // A finished assignment is no longer running.
  await peer.call('alp_handoff', { outcome: 'complete', summary: 'Read' });
  peer.finish('Read');
  await main.call('alp_wait', { assignments: [reporting] });
  main.finish('ok');
  await until(() => !runtime.status('root')!.sessions[0].activeTurnId, 'main idle again');
  await runtime.prompt('root', { clientMessageId: 'm3', delivery: 'auto', content: [{ type: 'text', text: 'And now?' }] });
  await until(() => main.started.length === 3, 'main\'s third turn');
  assert.deepEqual(snapshotOf(main, 2).contextFill.running, [{ assignment: silent, agent: 'peer', fill: 'unknown' }]);
});

test('the fill is a share of the working window: the configured autocompact caps the window the model reports', async t => {
  // agent.json autocompact 200k on a model that reports 1M (ALPD §77 g3): the share is of 200k.
  const { runtime, main } = await tree(t, {
    prefix: 'alp-context-fill-',
    options: directory => {
      const agentDir = path.join(directory, 'project', '.alp', 'agents', 'main');
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(path.join(agentDir, 'AGENT.md'), 'You are main.\n');
      writeFileSync(path.join(agentDir, 'agent.json'), JSON.stringify({ autocompact: 200_000 }));
      return {};
    },
  });
  await until(() => main.started.length === 1, 'main\'s first turn');
  main.usage(100_000, 1_000_000);
  main.finish('ok');
  await until(() => !runtime.status('root')!.sessions[0].activeTurnId, 'main idle');
  await runtime.prompt('root', { clientMessageId: 'm2', delivery: 'auto', content: [{ type: 'text', text: 'Again' }] });
  await until(() => main.started.length === 2, 'main\'s second turn');
  assert.equal(snapshotOf(main, 1).contextFill.self, 0.5);
});
