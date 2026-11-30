// An assignment's result as its requester reads it in rendered mail (t-55bb.6): labeled text instead of
// nested JSON, every field of the result and its handoff kept in full, and a result larger than a mail
// batch delivered whole, in a batch of its own, without holding back the mail after it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MAIL_BATCH_CHARS, renderMail, renderResult, takeBatch } from '@anhlp/alp-runtime/mailbox';
import type { MailEvent } from '@anhlp/alp-runtime/mailbox';
import { tree, until } from '../../../test/support/fake-agent.ts';

// `any`: results are JSON of every shape; the tests walk their fields.
type Json = any;

/** Real results from ALP's own run logs (assignment.finished, 2026-11-24..30), home paths and thread ids replaced. */
const samples: Json[] = JSON.parse(await readFile(new URL('./support/result-samples.json', import.meta.url), 'utf8'));

/** Every leaf of a value, with its path: what must reach the reader. */
function leaves(value: unknown, at = ''): Array<[string, string]> {
  if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, `${at}[${index}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => leaves(item, at ? `${at}.${key}` : key));
  return [[at, String(value)]];
}

/** Each line of each leaf appears in the text, and so does each field's name. */
function assertLossless(result: Json, text: string) {
  for (const [at, value] of leaves(result)) {
    for (const line of value.split('\n')) assert.ok(text.includes(line.trim()), `${at}: ${JSON.stringify(line.slice(0, 80))} is missing`);
    const key = at.split('.').at(-1)!.replace(/\[\d+\]$/, '');
    // The verdict's criterion, evidence, severity, where, problem: shown by position and label, as described in ALPD.
    if (!/^(criterion|result|severity|where|problem|outcome)$/.test(key)) assert.ok(text.includes(key), `field ${at} is not named`);
  }
}

test('real results: the text keeps every field and every line, and is no larger than the JSON it replaces', () => {
  const sizes = samples.map(result => {
    const before = JSON.stringify(result).length;
    const text = renderResult(result);
    assertLossless(result, text);
    assert.ok(text.length <= before, `${result.sessionId}: ${text.length} > ${before}`);
    return [before, text.length];
  });
  // Recorded for the review (t-55bb.6): reviewer p50, lead with a verdict and task, lead with a long final message, a peer's 1054-file worktree.
  assert.deepEqual(sizes.map(([before]) => before), [7166, 7177, 19025, 49739]);
  console.log(`result mail sizes, JSON → text: ${sizes.map(([before, after]) => `${before} → ${after}`).join(', ')}`);
});

const full = {
  agent: 'reviewer', runtime: 'claude', threadId: 'thread-1', sessionId: 'alp-child-1', status: 'completed',
  handoff: {
    outcome: 'partial', summary: 'Reviewed the diff.\nTwo criteria pass.',
    candidate: ['PR #1, head abc'], scope: ['packages/runtime/src/a.ts'], verification: ['npm test: 3 passed'],
    risks: ['flaky on Windows'], discovered: ['first thing found', 'second thing found\nwith a detail on a second line'],
    ownership: 'shared checkout, released',
    verdict: {
      result: 'fail',
      criteria: [
        { criterion: 'No field is lost', result: 'pass', evidence: 'test result-mail' },
        { criterion: 'CI green', result: 'fail', evidence: 'run 42 failed' },
        { criterion: 'Docs', result: 'not_checked', evidence: 'out of scope' },
      ],
      findings: [{ severity: 'high', where: 'mailbox.ts:90', problem: 'cut text', fix: 'keep it whole' }, { severity: 'low', where: 'x.ts:1', problem: 'naming' }],
    },
  },
  output: 'Final words.\n\nSecond paragraph.',
  error: 'something failed', denied: [{ tool: 'Bash', path: '/etc', reason: 'outside root' }], copyWarning: 'ran in your tree',
  verification: { ok: false, checks: [{ command: 'pnpm test', exitCode: 1 }] },
  worktree: { branch: 'alp/x', base: 'aaa', commit: 'bbb', files: ['a.ts', 'b.ts'], stat: '2 files changed', next: 'Apply it with alp_merge' },
  task: { id: 't-1', status: 'review', next: 'Verify the handoff' },
  someFutureField: { nested: [1, true, null] },
};

test('every handoff field, verdict criterion and finding, and every other result field reaches the reader', () => {
  const text = renderResult(full);
  assertLossless(full, text);
  for (const key of ['candidate', 'scope', 'verification', 'risks', 'discovered', 'ownership', 'summary', 'criteria', 'findings', 'denied', 'copyWarning', 'someFutureField']) {
    assert.match(text, new RegExp(`(^|\\n)${key}`), key);
  }
  assert.match(text, /^status: completed\nerror: something failed\nhandoff: partial\nsummary:\n {2}Reviewed the diff\.\n {2}Two criteria pass\.\nverdict: FAIL\n/);
  // One item per line, so each can be taken up on its own; a second line of an item is indented under it.
  assert.match(text, /\ndiscovered:\n- first thing found\n- second thing found\n {2}with a detail on a second line\n/);
  assert.match(text, /\ncriteria:\n- \[pass\] No field is lost\n {2}evidence: test result-mail\n- \[fail\] CI green\n {2}evidence: run 42 failed\n- \[not_checked\] Docs\n/);
  assert.match(text, /\nfindings:\n- \[high\] mailbox\.ts:90: cut text\n {2}fix: keep it whole\n- \[low\] x\.ts:1: naming\n/);
  assert.match(text, /\nworktree\.files \(2\): a\.ts, b\.ts\n/);
  assert.match(text, /\nsomeFutureField\.nested:\n- 1\n- true\n- null\n/);
  // The final message comes last, as written.
  assert.ok(text.endsWith('\noutput (final message):\nFinal words.\n\nSecond paragraph.'));
  // A result without a handoff says so; it is not silently left out.
  assert.match(renderResult({ status: 'failed', handoff: null, output: '' }), /^status: failed\nhandoff: none filed\noutput \(final message\): none$/);
});

test('rendered mail shows a result as text under its usual label, not as JSON', () => {
  const event: MailEvent = { id: '#4', kind: 'result', from: 'reviewer', assignment: 'alp-child-1', result: full };
  const text = renderMail([event]);
  assert.ok(text.includes(`[#4] result from reviewer, assignment alp-child-1:\n${renderResult(full)}`));
  assert.ok(!text.includes('"handoff"'));
});

const big = (id: string, assignment = 'alp-child-big'): MailEvent => ({ id, kind: 'result', from: 'peer', assignment, result: { status: 'completed', handoff: null, output: 'z'.repeat(MAIL_BATCH_CHARS + 2000) } });
const small = (id: string, assignment = 'alp-child-small'): MailEvent => ({ id, kind: 'note', from: 'peer', assignment, body: `note ${id}` });

test('a result larger than a batch goes whole in a batch of its own: older mail before it, newer mail in the next batch', () => {
  const mail = [small('#1'), big('#2'), small('#3'), small('#4')];
  const batches: string[][] = [];
  for (let batch = takeBatch(mail, () => true); batch.length; batch = takeBatch(mail, () => true)) {
    batches.push(batch.map(event => event.id));
    for (const event of batch) event.deliveredTurn = 'turn';
  }
  assert.deepEqual(batches, [['#1'], ['#2'], ['#3', '#4']]);
  // Rendered, it is never cut.
  assert.ok(renderMail([big('#9')]).includes('z'.repeat(MAIL_BATCH_CHARS + 2000)));
  // A batch is measured by the longer of an event's JSON and its text: a tiny result is longer as text.
  const tiny = (id: string): MailEvent => ({ id, kind: 'result', from: 'peer', assignment: 'alp-child-tiny', result: { status: 'failed', handoff: null, output: '' } });
  const tinyResult = tiny('#a').result!;
  const cost = JSON.stringify(tiny('#a')).length - JSON.stringify(tinyResult).length + renderResult(tinyResult).length;
  assert.ok(renderResult(tinyResult!).length > JSON.stringify(tinyResult).length);
  assert.ok(renderMail([tiny('#a')]).split('\n\n').at(-1)!.length < cost, 'the cost bounds the rendered mail');
  assert.deepEqual(takeBatch([tiny('#a'), tiny('#b'), tiny('#c')], () => true, 2 * cost).map(event => event.id), ['#a', '#b']);
  assert.deepEqual(takeBatch([tiny('#a'), tiny('#b'), tiny('#c')], () => true, 2 * cost - 1).map(event => event.id), ['#a']);
  // A wait for other mail is not held behind it.
  assert.deepEqual(takeBatch([big('#5'), small('#6')], event => event.assignment === 'alp-child-small').map(event => event.id), ['#6']);
});

test('mail queued behind a large result reaches the running turn without waiting for it to end', async t => {
  const { runtime, agents, main } = await tree(t, { options: () => ({ checkInMs: 0 }) });
  const ids: string[] = [];
  for (const job of ['A', 'B']) {
    ids.push((await main.call('alp_delegate', { agent: 'peer', task: `Job ${job}`, mode: 'read-only' })).assignmentId);
    await until(() => agents[ids.length]?.started.length, `job ${job} to start`);
  }
  main.finish('Two jobs run.');
  await until(() => !runtime.snapshot('root')!.activeTurnId, 'main to go idle');
  // Main is held while both finish, so their results and a note between them queue, and one release delivers them.
  const release = runtime.hold!('root')!;
  const outputs = { A: `A begins ${'a'.repeat(MAIL_BATCH_CHARS + 500)} A ends`, B: `B begins ${'b'.repeat(MAIL_BATCH_CHARS + 500)} B ends` };
  await agents[1].call('alp_handoff', { outcome: 'complete', summary: 'Job A done' });
  agents[1].finish(outputs.A);
  runtime.message('root', 'A short note between the two results');
  await agents[2].call('alp_handoff', { outcome: 'complete', summary: 'Job B done' });
  agents[2].finish(outputs.B);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(main.started.length, 1, 'held: no wake yet');
  release();
  await until(() => main.started.length === 2, 'the release to wake main');
  const received = () => [main.started[1].params.input.at(-1).text, ...main.steered].join('\n');
  // A goes alone, the note in the next batch, B in the one after: all in main's running turn, each whole.
  await until(() => [...Object.values(outputs), 'A short note between the two results'].every(text => received().includes(text)), 'every mail in the running turn');
  assert.ok(runtime.snapshot('root')!.activeTurnId, 'the turn is still running');
  assert.equal(main.steered.length, 2);
  for (const id of ids) assert.match(received(), new RegExp(`result from peer, assignment ${id}:\\nstatus: completed\\nhandoff: complete\\nsummary: Job [AB] done`));
  main.finish('Both received.');
});
