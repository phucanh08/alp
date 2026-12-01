// t-c212: the store never writes a client's MCP credentials to a session record, scrubs a tool
// call's command and output in the timeline, and the one-off repair removes them from a state
// directory written before. A fake token only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { createStore, scrubbedEnvelope } from '@anhlp/alp-daemon/store';
import { scrubStoredHostSecrets } from '../dist/persistence/scrub-host-secrets.js';
import { hostSecretValues } from '@anhlp/alp-runtime/index';
import { backup } from '@anhlp/alp-core';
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

test('a record keeps naming a withheld server until its spec has it again', async t => {
  const state = await scratch(t);
  const store = createStore(state);
  const file = path.join(state, 'sessions', 'ses_2.json');
  const base = { version: 1 as const, id: 'ses_2', rootId: 'ses_2', status: 'idle' as const, createdAt: 'x', updatedAt: 'x' };
  // Recovered: the spec on disk lacks paseo, and the record says so.
  await store.put({ ...base, spec: { cwd: state, mcpServers: { open: HOST.open } }, withheldMcp: ['paseo'] } as any);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).withheldMcp, ['paseo']);
  // The client gave paseo back without credentials: nothing is withheld any more.
  await store.put({ ...base, spec: { cwd: state, mcpServers: { open: HOST.open, paseo: { type: 'http', url: 'u' } } }, withheldMcp: ['paseo'] } as any);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).withheldMcp, undefined);
});

test('ordinary settings of a client\'s MCP servers stay readable in the timeline; its credentials do not', async t => {
  const state = await scratch(t);
  const store = createStore(state);
  store.rememberSecrets(hostSecretValues({
    tool: { type: 'stdio', command: 'tool', env: { NODE_ENV: 'production', HOST: 'localhost:8080', API_KEY: TOKEN } },
    web: { type: 'http', url: 'https://h.example/mcp', headers: { 'X-Region': 'europe-west1', Authorization: `Bearer ${TOKEN}` } },
  }));
  const said = { sessionId: 's', epoch: 'e', seq: 1, ts: 'x', cursor: 1, event: { type: 'item', item: { kind: 'assistant_message', id: 'a', text: `production on localhost:8080 in europe-west1, key ${TOKEN}` } } };
  await store.append('r', said as any);
  const [line] = (await readFile(path.join(state, 'timeline', 'r.jsonl'), 'utf8')).trim().split('\n').map(text => JSON.parse(text));
  assert.equal(line.event.item.text, 'production on localhost:8080 in europe-west1, key [redacted]');
});

test('scrubbing a long tool output takes linear time', () => {
  // Runs of name-like text without a separator made the log's NAME=value pattern backtrack (t-c212).
  for (const output of ['a.'.repeat(50_000), 'tokenabc.'.repeat(11_000), 'a='.repeat(50_000), `http://${'a:'.repeat(50_000)}`, `--${'a-'.repeat(50_000)}`]) {
    const envelope = { sessionId: 's', epoch: 'e', seq: 1, ts: 'x', event: { type: 'item', item: { kind: 'tool_call', id: 'i', callId: 'c', name: 'Bash', status: 'completed', detail: { type: 'shell', command: 'cat big', output } } } };
    const started = performance.now();
    scrubbedEnvelope(envelope as any, [TOKEN]);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1000, `${output.slice(0, 12)}… (${output.length} characters) took ${Math.round(elapsed)} ms`);
  }
});

test('the one-off repair removes client MCP credentials from records and live.json, and nothing else', async t => {
  const home = await scratch(t);
  const state = path.join(home, 'state');
  await mkdir(path.join(state, 'sessions'), { recursive: true });
  const leaking = { version: 1, id: 'a', rootId: 'a', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x', withheldMcp: ['earlier'] };
  const plain = { version: 1, id: 'b', rootId: 'b', spec: { cwd: '/p', mcpServers: { open: HOST.open } }, status: 'closed', createdAt: 'x', updatedAt: 'x' };
  await writeFile(path.join(state, 'sessions', 'a.json'), JSON.stringify(leaking), { mode: 0o600 });
  const plainText = JSON.stringify(plain);
  await writeFile(path.join(state, 'sessions', 'b.json'), plainText, { mode: 0o600 });
  await writeFile(path.join(state, 'sessions', 'broken.json'), '{', { mode: 0o600 });
  await writeFile(path.join(state, 'live.json'), JSON.stringify([{ assignmentId: 'x', spec: { cwd: '/p', mcpServers: HOST }, brief: `use ${TOKEN}` }, { assignmentId: 'y', spec: { cwd: '/p' } }]), { mode: 0o600 });
  const before = await snapshot(home);

  // A dry run reports and writes nothing.
  const dry = await scrubStoredHostSecrets(home);
  assert.deepEqual(await snapshot(home), before, 'a dry run changes no file');
  assert.equal(JSON.stringify(dry).includes(TOKEN), false, 'the report never holds a value');
  assert.deepEqual(dry.sessions, [{ file: path.join('state', 'sessions', 'a.json'), servers: ['paseo'], replaced: 0, fields: ['spec.mcpServers', 'withheldMcp'] }]);
  assert.deepEqual(dry.live, { file: path.join('state', 'live.json'), servers: ['paseo'], entries: 1, replaced: 1, fields: ['brief', 'spec.mcpServers', 'withheldMcp'] }, 'the fields a value is replaced in are named');
  assert.deepEqual(dry.unreadable, [path.join('state', 'sessions', 'broken.json')]);
  assert.deepEqual(dry.remaining, []);

  const applied = await scrubStoredHostSecrets(home, { apply: true });
  assert.deepEqual({ ...applied, apply: false }, dry, 'it does what the dry run said');
  for (const file of ['sessions/a.json', 'live.json']) assert.equal((await readFile(path.join(state, file), 'utf8')).includes(TOKEN), false, file);
  assert.deepEqual(JSON.parse(await readFile(path.join(state, 'sessions', 'a.json'), 'utf8')), { ...leaking, spec: { cwd: '/p', mcpServers: { open: HOST.open } }, withheldMcp: ['earlier', 'paseo'] });
  assert.equal(await readFile(path.join(state, 'sessions', 'b.json'), 'utf8'), plainText, 'a record without credentials is left as it was');
  assert.equal(await readFile(path.join(state, 'sessions', 'broken.json'), 'utf8'), '{');
  assert.deepEqual(JSON.parse(await readFile(path.join(state, 'live.json'), 'utf8')), [{ assignmentId: 'x', spec: { cwd: '/p', mcpServers: { open: HOST.open } }, brief: 'use [redacted]', withheldMcp: ['paseo'] }, { assignmentId: 'y', spec: { cwd: '/p' } }]);
  // The store still loads every record it loaded before.
  assert.deepEqual((await createStore(state).list()).map(record => record.id).sort(), ['a', 'b']);
  // A second run finds nothing to do; a home without state is not an error.
  const again = await scrubStoredHostSecrets(home, { apply: true });
  assert.deepEqual([again.sessions, again.live, again.timelines, again.values], [[], undefined, [], 0]);
  assert.deepEqual((await scrubStoredHostSecrets(path.join(home, 'missing'))).sessions, []);
});

test('the one-off repair replaces the values in old timelines and their history still reads', async t => {
  const home = await scratch(t);
  const state = path.join(home, 'state');
  await mkdir(path.join(state, 'sessions'), { recursive: true });
  await mkdir(path.join(state, 'timeline'), { recursive: true });
  await mkdir(path.join(home, 'logs'), { recursive: true });
  await writeFile(path.join(state, 'sessions', 'r.json'), JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  const OTHER = 'FAKE1111111111111111other';
  // As alpd wrote them before t-c212: the values as they were, in any string.
  const item = (cursor: number, text: string) => ({ sessionId: 'r', epoch: 'e', seq: cursor, ts: 'x', cursor, event: { type: 'item', item: { kind: 'assistant_message', id: `m${cursor}`, text } } });
  const lines = [item(1, 'hello'), item(2, `token Bearer ${TOKEN} here`), item(3, `quote "${TOKEN}" and ${OTHER}`), item(4, 'é unicode after')];
  await writeFile(path.join(state, 'timeline', 'r.jsonl'), lines.map(line => JSON.stringify(line) + '\n').join('') + `{"cut":"${TOKEN}`, { mode: 0o600 });
  await writeFile(path.join(state, 'timeline', 'r.branch-b.jsonl'), JSON.stringify(item(9, TOKEN)) + '\n', { mode: 0o600 });
  await writeFile(path.join(home, 'logs', 'alpd.log'), `old line ${TOKEN}\n`, { mode: 0o600 });
  // The history index over the old timeline (a line a crash cut short is not in it).
  const old = await createStore(state).history('r', 'r', { limit: 10 });
  assert.equal(old.items.length, 4);
  for (const suffix of ['.idx', '.history.json']) await access(path.join(state, 'timeline', `r.jsonl${suffix}`));

  const dry = await scrubStoredHostSecrets(home, { extraValues: [OTHER] });
  assert.deepEqual(dry.timelines, [
    { file: path.join('state', 'timeline', 'r.branch-b.jsonl'), lines: 1, replaced: 1 },
    { file: path.join('state', 'timeline', 'r.jsonl'), lines: 3, replaced: 4 },
  ]);
  assert.deepEqual(dry.indexes, [path.join('state', 'timeline', 'r.jsonl.idx'), path.join('state', 'timeline', 'r.jsonl.history.json')]);
  assert.deepEqual(dry.remaining, [{ file: path.join('logs', 'alpd.log'), occurrences: 1 }], 'what it does not change is named');
  await scrubStoredHostSecrets(home, { apply: true, extraValues: [OTHER] });
  for (const name of ['r.jsonl', 'r.branch-b.jsonl']) {
    const text = await readFile(path.join(state, 'timeline', name), 'utf8');
    assert.equal(text.includes(TOKEN) || text.includes(OTHER), false, name);
  }
  for (const suffix of ['.idx', '.history.json']) await assert.rejects(access(path.join(state, 'timeline', `r.jsonl${suffix}`)), { code: 'ENOENT' });
  // The history reads again, every line in its place with its cursor; only the values changed.
  const page = await createStore(state).history('r', 'r', { limit: 10 });
  assert.deepEqual(page.items.map((entry: any) => [entry.cursor, entry.event.item.text]), [[1, 'hello'], [2, 'token [redacted] here'], [3, 'quote "[redacted]" and [redacted]'], [4, 'é unicode after']]);
  assert.notEqual(page.generation, old.generation, 'cursors given out before are refused as stale, not misread');
  assert.equal(page.tipCursor, 4);
  assert.match(await readFile(path.join(state, 'timeline', 'r.jsonl'), 'utf8'), /\{"cut":"\[redacted\]$/, 'a cut line keeps its place, its value replaced');
  // Nothing is left to do.
  const again = await scrubStoredHostSecrets(home, { apply: true, extraValues: [OTHER] });
  assert.deepEqual([again.timelines, again.indexes], [[], []]);
});

test('a repair cut short while writing the timelines leaves the records, so a second run finds the values again', { skip: process.platform === 'win32' && 'chmod does not stop writes on Windows' }, async t => {
  const home = await scratch(t);
  const defer = teardown(t);
  const state = path.join(home, 'state');
  await mkdir(path.join(state, 'sessions'), { recursive: true });
  await mkdir(path.join(state, 'timeline'), { recursive: true });
  const record = JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' });
  await writeFile(path.join(state, 'sessions', 'r.json'), record, { mode: 0o600 });
  await writeFile(path.join(state, 'timeline', 'r.jsonl'), JSON.stringify({ cursor: 1, event: { text: TOKEN } }) + '\n', { mode: 0o600 });
  // No file can be created in the timeline directory: the timeline's write fails.
  await chmod(path.join(state, 'timeline'), 0o500);
  defer(() => chmod(path.join(state, 'timeline'), 0o700));
  await assert.rejects(scrubStoredHostSecrets(home, { apply: true }), { code: 'EACCES' });
  assert.equal(await readFile(path.join(state, 'sessions', 'r.json'), 'utf8'), record, 'the record keeps what the timelines are scrubbed with');
  await chmod(path.join(state, 'timeline'), 0o700);
  const report = await scrubStoredHostSecrets(home, { apply: true });
  assert.deepEqual([report.timelines.length, report.sessions.length], [1, 1]);
  assert.equal((await readFile(path.join(state, 'timeline', 'r.jsonl'), 'utf8')).includes(TOKEN), false);
});

test('the repair names every other file of the home that still holds a value, backups\' gzip content too, with counts only', async t => {
  const home = await scratch(t);
  const state = path.join(home, 'state');
  await mkdir(path.join(state, 'sessions'), { recursive: true });
  await writeFile(path.join(state, 'sessions', 'r.json'), JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  const put = async (relative: string, body: string | Buffer) => {
    await mkdir(path.dirname(path.join(home, relative)), { recursive: true });
    await writeFile(path.join(home, relative), body, { mode: 0o600 });
  };
  await put('runs/r.jsonl', `${JSON.stringify({ text: TOKEN })}\n${JSON.stringify({ text: `again ${TOKEN}` })}\n`);
  await put('boards/p.jsonl', JSON.stringify({ body: `Bearer ${TOKEN}` }) + '\n');
  await put('copies/c/settings.json', JSON.stringify({ token: TOKEN }));
  await put('backups/backup-1.alpbackup', gzipSync(JSON.stringify({ unit: 'state/sessions/', body: JSON.stringify({ headers: { Authorization: `Bearer ${TOKEN}` } }) }) + '\n'));
  await put('backups/broken.alpbackup', Buffer.from([0x1f, 0x8b, 0, 1, 2]));
  await put('runs/clean.jsonl', '{}\n');
  await put('worktrees/a1/notes.md', TOKEN);
  await put('copies/c/node_modules/x/index.js', TOKEN);

  const dry = await scrubStoredHostSecrets(home);
  assert.equal(JSON.stringify(dry).includes(TOKEN), false, 'the report never holds a value');
  assert.deepEqual(dry.remaining, [
    { file: path.join('backups', 'backup-1.alpbackup'), occurrences: 1 },
    { file: path.join('boards', 'p.jsonl'), occurrences: 1 },
    { file: path.join('copies', 'c', 'settings.json'), occurrences: 1 },
    { file: path.join('runs', 'r.jsonl'), occurrences: 2 },
  ]);
  assert.deepEqual(dry.notSearched, [path.join('copies', 'c', 'node_modules'), 'worktrees'], 'what it did not search is named');
  assert.deepEqual(dry.unreadable, [path.join('backups', 'broken.alpbackup')]);
  const applied = await scrubStoredHostSecrets(home, { apply: true });
  assert.deepEqual(applied.remaining, dry.remaining, 'it does not change them');
});

test('the repair searches the files inside a backup alp backup wrote, a value crossing a base64 chunk too', async t => {
  const home = await scratch(t);
  const sessions = path.join(home, 'state', 'sessions');
  await mkdir(sessions, { recursive: true });
  await writeFile(path.join(sessions, 'r.json'), JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  // A record whose title puts the token across the backup's 1 MiB chunk boundary.
  const prefix = '{"title":"';
  const pad = 'x'.repeat(1024 * 1024 - prefix.length - 5);
  await writeFile(path.join(sessions, 'big.json'), `${prefix}${pad}${TOKEN}"}`, { mode: 0o600 });
  await mkdir(path.join(home, 'backups'), { recursive: true, mode: 0o700 });
  await backup.createBackup({ home, out: path.join(home, 'backups', 'manual.alpbackup') });

  const dry = await scrubStoredHostSecrets(home);
  assert.equal(JSON.stringify(dry).includes(TOKEN), false, 'the report never holds a value');
  const held = dry.remaining.find(entry => entry.file === path.join('backups', 'manual.alpbackup'));
  assert.deepEqual(held, { file: path.join('backups', 'manual.alpbackup'), occurrences: 2, inner: ['state/sessions/big.json', 'state/sessions/r.json'] });
  const applied = await scrubStoredHostSecrets(home, { apply: true });
  assert.deepEqual(applied.remaining.find(entry => entry.file === held!.file), held, 'the backup is named after --apply too: the command does not change it');
  const again = await scrubStoredHostSecrets(home, { extraValues: [TOKEN] });
  assert.deepEqual(again.remaining.find(entry => entry.file === held!.file), held, 'a later run finds it through a value it is given');
});

test('the repair names a project\'s file inside a backup by its area, and searches other gzip content whole', async t => {
  const home = await scratch(t);
  const project = path.join(home, 'project');
  await mkdir(path.join(project, '.alp'), { recursive: true });
  await writeFile(path.join(project, '.alp', 'settings.json'), JSON.stringify({ note: TOKEN }));
  await mkdir(path.join(home, 'backups'), { recursive: true, mode: 0o700 });
  await backup.createBackup({ home, out: path.join(home, 'backups', 'p.alpbackup'), units: [], projects: [project] });
  await rm(project, { recursive: true, force: true });
  // Not a backup: one first line of 4 MiB, then a million empty lines, the token at each end.
  await writeFile(path.join(home, 'backups', 'raw.gz'), gzipSync(Buffer.concat([Buffer.from(TOKEN), Buffer.alloc(4 * 1024 * 1024, 'x'), Buffer.alloc(1_000_000, '\n'), Buffer.from(TOKEN)])));
  // Starts as a backup header would, then is not one: searched line by line, nothing breaks.
  await writeFile(path.join(home, 'backups', 'odd.gz'), gzipSync(`{"t":"header","format":"alp-backup",broken\n${TOKEN}\n`));
  // A file path holding terminal control characters is printed escaped.
  const lines = [{ t: 'header', format: 'alp-backup', version: 1 }, { t: 'file', area: 'home', path: 'runs/\u001b[31mx\n', chunks: 1 }, { t: 'data', b: Buffer.from(TOKEN).toString('base64') }];
  await writeFile(path.join(home, 'backups', 'ctl.alpbackup'), gzipSync(lines.map(line => JSON.stringify(line)).join('\n')));

  const dry = await scrubStoredHostSecrets(home, { extraValues: [TOKEN] });
  assert.equal(JSON.stringify(dry).includes(TOKEN), false, 'the report never holds a value');
  assert.deepEqual(dry.remaining, [
    { file: path.join('backups', 'ctl.alpbackup'), occurrences: 1, inner: ['runs/\\u001b[31mx\\u000a'] },
    { file: path.join('backups', 'odd.gz'), occurrences: 1, inner: ['(backup entries)'] },
    { file: path.join('backups', 'p.alpbackup'), occurrences: 1, inner: ['project:0:.alp/settings.json'] },
    { file: path.join('backups', 'raw.gz'), occurrences: 2 },
  ]);
});

test('a directory of the home it cannot read is named as not read, after --apply wrote, and the report still comes', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const home = await scratch(t);
  const defer = teardown(t);
  await mkdir(path.join(home, 'state', 'sessions'), { recursive: true });
  await writeFile(path.join(home, 'state', 'sessions', 'r.json'), JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  await mkdir(path.join(home, 'runs', 'locked'), { recursive: true });
  await writeFile(path.join(home, 'runs', 'locked', 'r.jsonl'), TOKEN);
  await writeFile(path.join(home, 'runs', 'open.jsonl'), TOKEN);
  await chmod(path.join(home, 'runs', 'locked'), 0o000);
  defer(() => chmod(path.join(home, 'runs', 'locked'), 0o700));

  const applied = await scrubStoredHostSecrets(home, { apply: true });
  assert.equal(applied.sessions.length, 1);
  assert.equal((await readFile(path.join(home, 'state', 'sessions', 'r.json'), 'utf8')).includes(TOKEN), false);
  assert.deepEqual(applied.unreadable, [path.join('runs', 'locked')]);
  assert.deepEqual(applied.remaining, [{ file: path.join('runs', 'open.jsonl'), occurrences: 1 }]);
});

test('a home given as a link is searched where it leads', { skip: process.platform === 'win32' }, async t => {
  const root = await scratch(t);
  const home = path.join(root, 'real');
  await mkdir(path.join(home, 'state', 'sessions'), { recursive: true });
  await writeFile(path.join(home, 'state', 'sessions', 'r.json'), JSON.stringify({ version: 1, id: 'r', rootId: 'r', spec: { cwd: '/p', mcpServers: HOST }, status: 'closed', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  await mkdir(path.join(home, 'runs'));
  await writeFile(path.join(home, 'runs', 'r.jsonl'), TOKEN);
  await symlink(home, path.join(root, 'link'));
  const dry = await scrubStoredHostSecrets(path.join(root, 'link'));
  assert.equal(dry.sessions.length, 1);
  assert.deepEqual(dry.remaining, [{ file: path.join('runs', 'r.jsonl'), occurrences: 1 }]);
});

/** Every file under `directory` with its contents. */
async function snapshot(directory: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files[path.join(entry.parentPath, entry.name)] = await readFile(path.join(entry.parentPath, entry.name), 'utf8');
  }
  return files;
}
