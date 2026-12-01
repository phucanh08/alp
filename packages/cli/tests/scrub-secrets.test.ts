// `alp daemon scrub-secrets` (t-230b) on a throwaway ALP_HOME written as alpd wrote it before t-c212:
// a fake token in a session record, live.json and a timeline. The built CLI runs as a user runs it.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireDaemonLock, daemonPaths, lockAlive, readLock, releaseDaemonLock } from '@anhlp/alp-client/index';
import { teardown } from '../../../test/support/teardown.ts';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const TOKEN = 'FAKE0000000000000000t230b';
const SERVERS = { paseo: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } }, open: { type: 'http', url: 'http://127.0.0.1:9/open' } };

async function leakingHome(t: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), 'alp-scrub-'));
  teardown(t)(() => rm(home, { recursive: true, force: true }));
  const state = path.join(home, 'state');
  await mkdir(path.join(state, 'sessions'), { recursive: true, mode: 0o700 });
  await mkdir(path.join(state, 'timeline'), { recursive: true, mode: 0o700 });
  await writeFile(path.join(state, 'sessions', 'ses_1.json'), JSON.stringify({ version: 1, id: 'ses_1', rootId: 'ses_1', spec: { cwd: home, mcpServers: SERVERS }, status: 'idle', createdAt: 'x', updatedAt: 'x' }), { mode: 0o600 });
  await writeFile(path.join(state, 'live.json'), JSON.stringify([{ assignmentId: 'a1', spec: { cwd: home, mcpServers: SERVERS } }], null, 2) + '\n', { mode: 0o600 });
  const line = (cursor: number, text: string) => JSON.stringify({ sessionId: 'ses_1', epoch: 'e', seq: cursor, ts: 'x', cursor, event: { type: 'item', item: { kind: 'assistant_message', id: `m${cursor}`, text } } }) + '\n';
  await writeFile(path.join(state, 'timeline', 'ses_1.jsonl'), line(1, 'hello') + line(2, `the header was Bearer ${TOKEN}`), { mode: 0o600 });
  return home;
}

function alp(home: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, ALP_HOME: home }, encoding: 'utf8', timeout: 60_000 });
  assert.ifError(result.error);
  assert.equal(`${result.stdout}${result.stderr}`.includes(TOKEN), false, 'no value is ever printed');
  return result;
}

/** Every file and directory under `home`. */
async function files(home: string) {
  return (await readdir(home, { recursive: true })).map(String).sort();
}

/** The files under `home` that hold the token. */
async function holding(home: string) {
  const found: string[] = [];
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && (await readFile(path.join(entry.parentPath, entry.name), 'utf8')).includes(TOKEN)) found.push(path.relative(home, path.join(entry.parentPath, entry.name)));
  }
  return found.sort();
}

test('alp daemon scrub-secrets reports without --apply, and with it leaves no token in ALP_HOME', async t => {
  const home = await leakingHome(t);
  const all = [path.join('state', 'live.json'), path.join('state', 'sessions', 'ses_1.json'), path.join('state', 'timeline', 'ses_1.jsonl')];
  assert.deepEqual(await holding(home), all);

  const listed = await files(home);
  const dry = alp(home, 'daemon', 'scrub-secrets');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /dry run: nothing was changed; pass --apply to write/);
  assert.match(dry.stdout, /state[\\/]sessions[\\/]ses_1\.json: would withhold paseo; 0 values to replace/);
  assert.match(dry.stdout, /state[\\/]timeline[\\/]ses_1\.jsonl: 1 line, 1 value to replace/);
  assert.deepEqual(await holding(home), all, 'a dry run changes nothing');
  assert.deepEqual(await files(home), listed, 'a dry run leaves no file behind (lock, start hold, temporary file)');
  assert.match(dry.stdout, /state[\\/]live\.json: 1 entry; would withhold paseo; 0 values to replace; fields to change: spec\.mcpServers, withheldMcp/);
  assert.match(dry.stdout, /no other file of the home holds a value after --apply \(searched: the whole home, the files inside backups too\)/);

  const applied = alp(home, 'daemon', 'scrub-secrets', '--apply', '--json');
  assert.equal(applied.status, 0, applied.stderr);
  const report = JSON.parse(applied.stdout);
  assert.equal(report.apply, true);
  assert.deepEqual(report.sessions.map((change: any) => change.servers), [['paseo']]);
  assert.deepEqual(report.timelines.map((change: any) => [change.file, change.lines]), [[path.join('state', 'timeline', 'ses_1.jsonl'), 1]]);
  assert.deepEqual(await holding(home), [], 'no file in ALP_HOME holds the token');
  const record = JSON.parse(await readFile(path.join(home, 'state', 'sessions', 'ses_1.json'), 'utf8'));
  assert.deepEqual([Object.keys(record.spec.mcpServers), record.withheldMcp, record.status], [['open'], ['paseo'], 'idle'], 'the session stays, without the credentialed server');
  assert.equal(lockAlive(await readLock(home)), false, 'the lock taken for the repair is released');

  const again = alp(home, 'daemon', 'scrub-secrets', '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /nothing to change/);
});

test('alp daemon scrub-secrets refuses while alpd runs for that home and changes nothing', async t => {
  const home = await leakingHome(t);
  // This test process holds alpd's lock, as a running alpd does.
  await acquireDaemonLock(home, { version: 'test', protocolVersion: 1, socket: daemonPaths(home).socket });
  teardown(t)(() => releaseDaemonLock(home));
  const before = await holding(home);
  const refused = alp(home, 'daemon', 'scrub-secrets', '--apply');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /alpd is running \(pid \d+\); stop it first with alp daemon stop/);
  assert.deepEqual(await holding(home), before);
});

test('alp --help names alp daemon scrub-secrets and its flags', () => {
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 10_000 });
  assert.match(`${help.stdout}${help.stderr}`, /alp daemon scrub-secrets \[--apply\] \[--json\] \[--values-file FILE\]/);
});

test('alp daemon scrub-secrets --values-file replaces the values it names, refuses short ones, and lets go of the lock on failure', async t => {
  const home = await leakingHome(t);
  const OTHER = 'FAKE2222222222222222valuesfile';
  await writeFile(path.join(home, 'state', 'timeline', 'ses_2.jsonl'), JSON.stringify({ cursor: 1, event: { text: `old ${OTHER}` } }) + '\n', { mode: 0o600 });
  const short = path.join(home, 'short.txt');
  await writeFile(short, 'abc\n', { mode: 0o600 });
  const refused = alp(home, 'daemon', 'scrub-secrets', '--apply', `--values-file=${short}`);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /1 value in --values-file is shorter than 8 characters/);
  assert.equal(refused.stderr.includes('abc'), false, 'the refused value is not printed');
  assert.equal(lockAlive(await readLock(home)), false, 'the lock is released after a failure');
  assert.equal((await holding(home)).length, 3, 'nothing was changed');

  const values = path.join(home, 'values.txt');
  await writeFile(values, `${OTHER}\n`, { mode: 0o600 });
  const applied = alp(home, 'daemon', 'scrub-secrets', '--apply', '--json', '--values-file', values);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.stdout.includes(OTHER), false);
  assert.deepEqual(await holding(home), []);
  assert.equal((await readFile(path.join(home, 'state', 'timeline', 'ses_2.jsonl'), 'utf8')).includes(OTHER), false);
});

test('alp daemon run --scrub-host-secrets refuses without the lock of alp daemon scrub-secrets', async t => {
  const home = await leakingHome(t);
  const direct = alp(home, 'daemon', 'run', '--scrub-host-secrets', '--apply');
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /this repair runs only through alp daemon scrub-secrets/);
  assert.equal((await holding(home)).length, 3, 'nothing was changed');
  assert.equal(lockAlive(await readLock(home)), false, 'no alpd was started');
});
