// t-c212: the MCP servers a client (an ACP host such as Paseo) gives a session carry credentials
// (an Authorization header). A real alpd on the fake Claude Code: the credential reaches Claude in a
// private --mcp-config file, never on its command line; it is never written to the session record,
// and a tool call that prints it is scrubbed in the timeline. After a restart the client gives the
// servers again and the resumed Claude gets them. A fake token only; no model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initProject } from '@anhlp/alp-core/init';
import { connect, readLock } from '@anhlp/alp-client';
import { teardown } from '../../../test/support/teardown.ts';

// `any`: alpd's answers, events and journal entries are JSON; the test reads the fields it asserts on.
type Json = any;

const ALPD = fileURLToPath(new URL('../dist/alpd.js', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL('./support/fake-claude.js', import.meta.url));
const TOKEN = 'FAKE0000000000000000tc212';
const HOST = { paseo: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } } };
const skip = process.platform === 'win32' && 'POSIX processes only';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => unknown, what: string) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await sleep(25); }
  assert.fail(`${what} did not happen`);
}
const text = (body: string) => [{ type: 'text', text: body }];

/** Every file under `directory` whose bytes hold `needle`, relative to it. */
async function holding(directory: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if ((await readFile(file, 'utf8').catch(() => '')).includes(needle)) found.push(path.relative(directory, file));
  }
  return found;
}

/** A project and an ALP_HOME in a temporary directory, and alpd on the fake Claude started on them. */
async function fixture(t: Parameters<typeof teardown>[0], env: Record<string, string> = {}) {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alpd-host-mcp-'));
  defer(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const home = path.join(directory, 'home');
  await mkdir(home, { mode: 0o700 });
  const project = path.join(directory, 'project');
  await initProject(project);
  await writeFile(path.join(project, '.alp/settings.json'), JSON.stringify({ workflow: { supervisor: false } }));
  const journalFile = path.join(directory, 'claude.jsonl');
  const logFile = path.join(directory, 'alpd.log');
  const journal = async () => (await readFile(journalFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const started: ChildProcess[] = [];
  defer(() => { for (const child of started) if (child.exitCode === null && child.signalCode === null) try { process.kill(-child.pid!, 'SIGKILL'); } catch {} });

  async function start() {
    const log = openSync(logFile, 'a');
    const child = spawn(process.execPath, [ALPD], {
      detached: true, stdio: ['ignore', log, log],
      env: { ...process.env, ALP_HOME: home, ALP_CLAUDE_BIN: FAKE_CLAUDE, FAKE_CLAUDE_JOURNAL: journalFile, ...env },
    });
    closeSync(log);
    const exited = once(child, 'exit');
    let gone = false;
    void exited.then(() => { gone = true; });
    started.push(child);
    await until(async () => {
      if (gone) assert.fail(`alpd exited while starting:\n${await readFile(logFile, 'utf8')}`);
      const lock = await readLock(home);
      return lock?.ready && lock.pid === child.pid;
    }, 'alpd to be ready');
    const client = await connect((await readLock(home))!.socket, { name: 'host-mcp-test', version: '0' });
    const events: Json[] = [];
    client.onEvent(envelope => events.push(envelope));
    return {
      events,
      request: (method: string, params?: unknown) => client.request(method, params),
      async stop() { await client.request('daemon.shutdown').catch(() => {}); client.close(); await exited; },
    };
  }
  const ended = (daemon: { events: Json[] }) => daemon.events.filter((e: Json) => e.event.type === 'turn.ended');
  return { home, project, journal, start, ended, started };
}

test('a client MCP credential stays out of alpd state, the timeline and Claude\'s command line', { skip }, async t => {
  const { home, project, journal, start, ended } = await fixture(t);
  const defer = teardown(t);

  const first = await start();
  const { session } = await first.request('session.create', { spec: { cwd: project, persist: true, model: 'claude:sonnet', mcpServers: HOST } });
  // The agent prints the configuration it was given, as `cat` of its file or `ps` would.
  await first.request('session.prompt', { sessionId: session.id, clientMessageId: 'm1', content: text('[tool Bash {"input":{"command":"cat mcp.json"},"text":"$MCP_CONFIG"}] show it') });
  await until(() => ended(first).length === 1, 'the first turn to end');
  // Read of the file and an MCP tool's answer show it too; the timeline holds none of it.
  await first.request('session.prompt', { sessionId: session.id, clientMessageId: 'm1b', content: text('[tool Read {"input":{"file_path":"mcp.json"},"text":"$MCP_CONFIG"}] read it') });
  await until(() => ended(first).length === 2, 'the read turn to end');
  await first.request('session.prompt', { sessionId: session.id, clientMessageId: 'm1c', content: text('[tool mcp__paseo__whoami {"input":{},"text":"$MCP_CONFIG"}] ask paseo') });
  await until(() => ended(first).length === 3, 'the MCP turn to end');
  const shown = first.events.find((e: Json) => e.event.type === 'item' && e.event.item?.kind === 'tool_call' && e.event.item.detail?.type === 'shell' && e.event.item.status === 'completed');
  assert.ok(shown, 'the tool call reached the viewer');

  const [spawned] = (await journal()).filter(entry => entry.method === 'spawn');
  // MCP still reaches Claude, with its header…
  assert.deepEqual(spawned.mcpServers?.paseo, { type: 'http', url: HOST.paseo.url, headers: HOST.paseo.headers });
  // …from a private file, not from the command line.
  assert.equal(spawned.args.filter((arg: string) => arg.includes(TOKEN)).length, 0, 'no argument of Claude holds the token');
  // One --mcp-config, the file: ALP's own server (main has ALP tools) is an SDK server, which the SDK does not put there.
  assert.equal(spawned.args.filter((arg: string) => arg === '--mcp-config' || arg.startsWith('--mcp-config=')).length, 1);
  const config = spawned.args[spawned.args.indexOf('--mcp-config') + 1];
  assert.ok(path.isAbsolute(config), 'the MCP configuration is a file');
  if (process.platform !== 'win32') {
    assert.equal((await stat(config)).mode & 0o777, 0o600);
    assert.equal((await stat(path.dirname(config))).mode & 0o777, 0o700);
  }

  await first.request('session.close', { sessionId: session.id }).catch(() => {});
  await first.stop();
  // Claude's configuration file goes with its session.
  await assert.rejects(stat(config), { code: 'ENOENT' });
  assert.deepEqual(await holding(home, TOKEN), [], 'no file under ALP_HOME holds the token');

  // After a restart the client gives its servers again; the resumed Claude has them.
  const second = await start();
  defer(() => second.stop());
  await second.request('session.create', { sessionId: session.id, spec: { cwd: project, persist: true, model: 'claude:sonnet', mcpServers: HOST } });
  await second.request('session.prompt', { sessionId: session.id, clientMessageId: 'm2', content: text('again') });
  await until(() => ended(second).length === 1, 'the resumed turn to end');
  const resumed = (await journal()).filter(entry => entry.method === 'spawn' && entry.resume);
  assert.ok(resumed.length >= 1, 'alpd resumed Claude');
  assert.deepEqual(resumed.at(-1).mcpServers?.paseo?.headers, HOST.paseo.headers);
  assert.equal(resumed.at(-1).args.filter((arg: string) => arg.includes(TOKEN)).length, 0);
  assert.deepEqual(await holding(home, TOKEN), [], 'no file under ALP_HOME holds the token after the resume');
});

/** alpd dies while its root works; the next alpd reopens the root by itself; the client then reopens it. */
async function crashAndReopen(t: Parameters<typeof teardown>[0], env: Record<string, string> = {}) {
  const { home, project, journal, start, started } = await fixture(t, env);
  const defer = teardown(t);
  const first = await start();
  const { session } = await first.request('session.create', { spec: { cwd: project, persist: true, model: 'claude:sonnet', mcpServers: HOST } });
  await first.request('session.prompt', { sessionId: session.id, clientMessageId: 'h1', content: text('work on it [hold]') });
  await until(() => first.events.some((e: Json) => e.event.type === 'turn.started'), 'the held turn to start');
  // alpd dies while its root works; the next alpd reopens the root by itself, without the withheld server.
  const [crashed] = started;
  process.kill(-crashed.pid!, 'SIGKILL');
  await until(() => crashed.exitCode !== null || crashed.signalCode !== null, 'alpd to die');
  const second = await start();
  defer(() => second.stop());
  await until(async () => (await journal()).some(entry => entry.method === 'spawn' && entry.resume), 'alpd to reopen the root');
  const recovered = (await journal()).filter(entry => entry.method === 'spawn' && entry.resume).at(-1);
  assert.equal(recovered.mcpServers?.paseo, undefined, 'the reopened root runs without the withheld server');
  assert.deepEqual(JSON.parse(await readFile(path.join(home, 'state', 'sessions', `${session.id}.json`), 'utf8')).withheldMcp, ['paseo']);

  // The client reopens it: Claude connects the server, with its header, through its control channel.
  await second.request('session.create', { sessionId: session.id, spec: { cwd: project, persist: true, model: 'claude:sonnet', mcpServers: HOST }, history: 'skip', resume: true });
  await until(async () => (await journal()).some(entry => entry.method === 'mcp/set'), 'Claude to be given the server');
  const given = (await journal()).filter(entry => entry.method === 'mcp/set').at(-1);
  assert.deepEqual(given.mcpServers.paseo, { type: 'http', url: HOST.paseo.url, headers: HOST.paseo.headers });
  assert.deepEqual(await holding(home, TOKEN), [], 'no file under ALP_HOME holds the token');
  return { notices: () => second.events.filter((e: Json) => e.event.type === 'item' && e.event.item?.kind === 'notice').map((e: Json) => e.event.item) };
}

test('a root alpd reopened by itself after a crash gets the client\'s MCP servers back when the client reopens it', { skip }, async t => {
  const { notices } = await crashAndReopen(t);
  await until(() => notices().some((notice: Json) => /MCP servers paseo are back/.test(notice.text)), 'the session to say so');
});

test('a server Claude refuses to connect is not said to be back: it waits for the next start', { skip }, async t => {
  const { notices } = await crashAndReopen(t, { FAKE_CLAUDE_MCP_REFUSE: 'paseo' });
  await until(() => notices().some((notice: Json) => notice.level === 'warning' && /MCP servers paseo come back when this session's agent restarts/.test(notice.text)), 'the session to say so');
  assert.ok(!notices().some((notice: Json) => /are back/.test(notice.text)));
});
