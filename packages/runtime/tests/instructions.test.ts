import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initProject } from '@anhlp/alp-core/init';
import { createAlpRuntime } from '@anhlp/alp-runtime';

// `any`: the app-server requests the fake records are JSON of every shape; the test reads their fields.
type Json = any;
type FakeRuntime = { calls: { method: string, params: Json }[], threadId: string };

function fakeTransport(runtimes: FakeRuntime[]) {
  return () => {
    const runtime = {
      calls: [] as FakeRuntime['calls'], threadId: `thread-${runtimes.length}`,
      async initialize() {}, onNotification() {}, onFailure() {}, onRequest() {}, async close() {},
      async request(method: string, params: Json) { this.calls.push({ method, params }); return method.startsWith('thread/') ? { thread: { id: this.threadId } } : {}; },
    };
    runtimes.push(runtime);
    return runtime;
  };
}

test('each session records a digest of its instructions, and of ALP.md and AGENT.md, so a change shows in the run log', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-instructions-'));
  const root = path.join(directory, 'project');
  await initProject(root);
  const runs = path.join(directory, 'runs');
  const runtimes: FakeRuntime[] = [];
  const runtime = createAlpRuntime({ transport: fakeTransport(runtimes), supervisor: false, libraryDir: path.join(directory, 'home'), runLogDir: runs });
  t.after(() => runtime.shutdown());
  // After hooks run in the order they are added: remove the files only once that has stopped.
  t.after(() => rm(directory, { recursive: true, force: true }));
  // The run log is written in the background: wait for the entry.
  const log = async (id: string) => {
    for (let i = 0; i < 400; i++) {
      const entries = (await readFile(path.join(runs, `${id}.jsonl`), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.event === 'instructions');
      if (entries.length) return entries;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail(`no instructions entry for ${id}`);
  };

  const first = await runtime.open('one', { cwd: root });
  const [before] = await log('one');
  assert.match(before.sha, /^[0-9a-f]{12}$/);
  assert.equal(first.instructionsSha, before.sha);
  assert.equal(before.agent, 'main');
  assert.equal(before.chars, runtimes[0].calls[0].params.developerInstructions.length);

  await appendFile(path.join(root, 'ALP.md'), '\nAlways write tests first.\n');
  await runtime.open('two', { cwd: root });
  const [after] = await log('two');
  assert.notEqual(after.sha, before.sha);
  assert.notEqual(after.parts.project.sha, before.parts.project.sha);
  assert.equal(after.parts.agent.sha, before.parts.agent.sha);
  // How many characters each part holds (t-55bb.1): the appended line shows in ALP.md's part alone.
  assert.ok(after.parts.project.chars > before.parts.project.chars);
  assert.equal(after.parts.agent.chars, before.parts.agent.chars);
  assert.ok(before.parts.agent.chars > 0 && before.parts.delegation.chars > 0 && before.parts.board.chars > 0 && before.parts.tasks.chars > 0);
  // The parts are the whole text: their characters and the blank lines between them add up to it.
  const named = Object.values(before.parts as Record<string, { chars: number }>);
  const sum = named.reduce((total, part) => total + part.chars, 0);
  assert.ok(sum <= before.chars && before.chars - sum <= 2 * (named.length + 4), `${sum} of ${before.chars}`);

});
