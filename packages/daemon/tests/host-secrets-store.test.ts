// t-c212: the store never writes a client's MCP credentials to a session record, scrubs a tool
// call's command and output in the timeline, and the one-off repair removes them from a state
// directory written before. A fake token only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStore, scrubbedEnvelope } from '@anhlp/alp-daemon/store';
import { scrubStoredHostSecrets } from '../dist/persistence/scrub-host-secrets.js';
import { teardown } from '../../../test/support/teardown.ts';

const TOKEN = 'FAKE0000000000000000tc212';
const HOST = {
  paseo: { type: 'http' as const, url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } },
  open: { type: 'http' as const, url: 'http://127.0.0.1:9/open' },
};

async function scratch(t: Parameters<typeof teardown>[0]) {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-store-secrets-'));
  defer(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('a session record is written without the client\'s MCP credentials', async t => {
  const state = await scratch(t);
  const store = createStore(state);
  const record = { version: 1 as const, id: 'ses_1', rootId: 'ses_1', spec: { cwd: state, mcpServers: HOST }, status: 'idle' as const, createdAt: 'x', updatedAt: 'x' };
  await store.put(record as any);
  const written = await readFile(path.join(state, 'sessions', 'ses_1.json'), 'utf8');
  assert.equal(written.includes(TOKEN), false);
  assert.deepEqual(JSON.parse(written).spec.mcpServers, { open: HOST.open });
  assert.deepEqual(JSON.parse(written).withheldMcp, ['paseo'], 'the record names what it left out');
  assert.deepEqual(record.spec.mcpServers, HOST, 'the record in memory keeps them');
});

test('a tool call\'s command and output are scrubbed in the timeline, other items unchanged', async t => {
  const state = await scratch(t);
  const store = createStore(state);
  const tool = (detail: object) => ({ sessionId: 's', epoch: 'e', seq: 1, ts: 'x', event: { type: 'item', item: { kind: 'tool_call', id: 'i', callId: 'c', name: 'Bash', status: 'completed', detail } } });
  const leaking = tool({ type: 'shell', command: `curl -H "Authorization: Bearer ${TOKEN}" x`, output: `{"headers":{"Authorization":"Bearer ${TOKEN}"}}` });
  const clean = tool({ type: 'shell', command: 'ls', output: 'a\nb' });
  const message = { sessionId: 's', epoch: 'e', seq: 2, ts: 'x', event: { type: 'item', item: { kind: 'assistant_message', id: 'm', text: 'hi' } } };
  assert.equal(scrubbedEnvelope(clean as any), clean);
  assert.equal(scrubbedEnvelope(message as any), message);
  await store.append('r', { ...leaking, cursor: 1 } as any);
  await store.append('r', { ...clean, cursor: 2 } as any);
  await store.createTimeline('f', [{ ...leaking, cursor: 1 } as any]);
  for (const name of ['r.jsonl', 'f.jsonl']) {
    const written = await readFile(path.join(state, 'timeline', name), 'utf8');
    assert.equal(written.includes(TOKEN), false, name);
    assert.match(written, /\[redacted\]/);
  }
  const [first, second] = (await readFile(path.join(state, 'timeline', 'r.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.match(first.event.item.detail.command, /^curl /);
  assert.deepEqual(second.event.item.detail, clean.event.item.detail);
  // A long output is not cut.
  const long = tool({ type: 'shell', command: 'cat', output: 'x'.repeat(10_000) });
  assert.equal(scrubbedEnvelope(long as any), long);
});

test('a credential alpd holds is replaced in every string of a timeline line, whatever the item', async t => {
  const state = await scratch(t);
  const store = createStore(state);
  store.rememberSecrets([`Bearer ${TOKEN}`, TOKEN]);
  const config = JSON.stringify({ mcpServers: HOST });
  const item = (seq: number, item: object) => ({ sessionId: 's', epoch: 'e', seq, ts: 'x', cursor: seq, event: { type: 'item', item } });
  const lines = [
    item(1, { kind: 'tool_call', id: 'r', callId: 'r', name: 'Read', status: 'completed', detail: { type: 'read', filePath: '/tmp/alp-mcp-1-abcdef/mcp.json', content: config } }),
    item(2, { kind: 'tool_call', id: 'm', callId: 'm', name: 'mcp__paseo__x', status: 'completed', detail: { type: 'unknown', input: { auth: TOKEN }, output: [{ text: `token ${TOKEN}` }] } }),
    item(3, { kind: 'assistant_message', id: 'a', text: `Your token is ${TOKEN}.` }),
  ];
  for (const line of lines) await store.append('r', line as any);
  const written = await readFile(path.join(state, 'timeline', 'r.jsonl'), 'utf8');
  assert.equal(written.includes(TOKEN), false);
  const [read, mcp, said] = written.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(JSON.parse(read.event.item.detail.content).mcpServers.paseo.headers, { Authorization: '[redacted]' });
  assert.equal(read.event.item.detail.filePath, '/tmp/alp-mcp-1-abcdef/mcp.json');
  assert.deepEqual(mcp.event.item.detail, { type: 'unknown', input: { auth: '[redacted]' }, output: [{ text: 'token [redacted]' }] });
  assert.equal(said.event.item.text, 'Your token is [redacted].');
  // A line without one is the same object.
  const clean = item(4, { kind: 'assistant_message', id: 'b', text: 'hello' });
  assert.equal(scrubbedEnvelope(clean as any, [TOKEN]), clean);
});

test('the one-off repair removes client MCP credentials from records and live.json, and nothing else', async t => {
  const state = await scratch(t);
  await mkdir(path.join(state, 'sessions'));
  const leaking = { version: 1, id: 'a', rootId: 'a', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' };
  const plain = { version: 1, id: 'b', rootId: 'b', spec: { cwd: '/p', mcpServers: { open: HOST.open } }, status: 'closed', createdAt: 'x', updatedAt: 'x' };
  await writeFile(path.join(state, 'sessions', 'a.json'), JSON.stringify(leaking), { mode: 0o600 });
  const plainText = JSON.stringify(plain);
  await writeFile(path.join(state, 'sessions', 'b.json'), plainText, { mode: 0o600 });
  await writeFile(path.join(state, 'sessions', 'broken.json'), '{', { mode: 0o600 });
  await writeFile(path.join(state, 'live.json'), JSON.stringify([{ assignmentId: 'x', spec: { cwd: '/p', mcpServers: HOST } }, { assignmentId: 'y', spec: { cwd: '/p' } }]), { mode: 0o600 });

  assert.deepEqual(await scrubStoredHostSecrets(state), { sessions: 1, live: true });
  for (const file of ['sessions/a.json', 'live.json']) assert.equal((await readFile(path.join(state, file), 'utf8')).includes(TOKEN), false, file);
  assert.deepEqual(JSON.parse(await readFile(path.join(state, 'sessions', 'a.json'), 'utf8')), { ...leaking, spec: { cwd: '/p', mcpServers: { open: HOST.open } }, withheldMcp: ['paseo'] });
  assert.equal(await readFile(path.join(state, 'sessions', 'b.json'), 'utf8'), plainText, 'a record without credentials is left as it was');
  assert.equal(await readFile(path.join(state, 'sessions', 'broken.json'), 'utf8'), '{');
  assert.deepEqual(JSON.parse(await readFile(path.join(state, 'live.json'), 'utf8')), [{ assignmentId: 'x', spec: { cwd: '/p', mcpServers: { open: HOST.open } }, withheldMcp: ['paseo'] }, { assignmentId: 'y', spec: { cwd: '/p' } }]);
  // A second run finds nothing to do; a missing state directory is not an error.
  assert.deepEqual(await scrubStoredHostSecrets(state), { sessions: 0, live: false });
  assert.deepEqual(await scrubStoredHostSecrets(path.join(state, 'missing')), { sessions: 0, live: false });
});
