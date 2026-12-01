// t-c212: a client's MCP servers with credentials (headers, env) are never written to live.json,
// and Claude gets its process MCP servers in a private --mcp-config file, never on its command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeTransport, hostSecretValues, reclaimMcpDirectories, withheldHostServers, withoutHostSecrets } from '@anhlp/alp-runtime';
import { createLiveBook } from '../dist/sessions/lifecycle/live.js';
import { teardown } from '../../../test/support/teardown.ts';

const TOKEN = 'FAKE0000000000000000tc212';
const HOST = {
  paseo: { type: 'http' as const, url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } },
  tool: { type: 'stdio' as const, command: 'tool', args: ['--serve'], env: { TOOL_TOKEN: TOKEN } },
  open: { type: 'http' as const, url: 'http://127.0.0.1:9/open' },
};

test('withoutHostSecrets leaves out the servers that carry credentials and keeps the rest', () => {
  const spec = { cwd: '/p', mcpServers: HOST };
  assert.deepEqual(withoutHostSecrets(spec), { cwd: '/p', mcpServers: { open: HOST.open } });
  assert.deepEqual(spec.mcpServers, HOST, 'the spec in memory is unchanged');
  const plain = { cwd: '/p', mcpServers: { open: HOST.open, empty: { type: 'http' as const, url: 'u', headers: {} } } };
  assert.equal(withoutHostSecrets(plain), plain);
  const none: { cwd: string, mcpServers?: undefined } = { cwd: '/p' };
  assert.equal(withoutHostSecrets(none), none);
  assert.deepEqual(withheldHostServers(spec), ['paseo', 'tool']);
});

test('credentials in a URL or in arguments count too; plain headers do not', () => {
  const servers = {
    query: { type: 'http' as const, url: `https://h.example/mcp?key=${TOKEN}` },
    user: { type: 'http' as const, url: `https://me:${TOKEN}@h.example/mcp` },
    flag: { type: 'stdio' as const, command: 'tool', args: ['--api-key', TOKEN] },
    inline: { type: 'stdio' as const, command: 'tool', args: [`--token=${TOKEN}`] },
    plain: { type: 'http' as const, url: 'https://h.example/mcp', headers: { 'Content-Type': 'application/json' } },
    args: { type: 'stdio' as const, command: 'tool', args: ['--port', '8080', '/srv/data'] },
  };
  assert.deepEqual(withheldHostServers({ mcpServers: servers }), ['query', 'user', 'flag', 'inline']);
  const values = hostSecretValues(servers);
  assert.ok(values.includes(TOKEN));
  assert.ok(!values.includes('application/json') && !values.includes('/srv/data'));
  // A token as the URL's user name (`https://<token>@host`) is a literal too.
  assert.deepEqual(hostSecretValues({ bare: { type: 'http' as const, url: `https://${TOKEN}@h.example/mcp` } }), [TOKEN]);
  // `--token=VALUE` gives VALUE alone too.
  assert.deepEqual(hostSecretValues({ inline: servers.inline }), [TOKEN]);
  // Ordinary settings make a server withheld but are never replaced in text.
  const settings = { tool: { type: 'stdio' as const, command: 'tool', env: { NODE_ENV: 'production', HOST: 'localhost:8080', API_KEY: TOKEN } }, web: { type: 'http' as const, url: 'https://h.example/mcp', headers: { 'X-Region': 'europe-west1', Authorization: `Bearer ${TOKEN}` } } };
  assert.deepEqual(withheldHostServers({ mcpServers: settings }), ['tool', 'web']);
  assert.deepEqual(hostSecretValues(settings), [TOKEN, `Bearer ${TOKEN}`]);
  // `Bearer <token>` gives the token alone too; short values are never replaced in text.
  assert.deepEqual(hostSecretValues({ a: HOST.paseo, b: { type: 'http', url: 'u', headers: { 'X-Key': 'short' } } }), [`Bearer ${TOKEN}`, TOKEN]);
});

test('reclaimMcpDirectories removes the private MCP directories of processes that are gone, and nothing else', async t => {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-mcp-reclaim-'));
  defer(() => rm(directory, { recursive: true, force: true }));
  // A pid that ran and exited.
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  const names = { dead: `alp-mcp-${gone}-abc123`, mine: `alp-mcp-${process.pid}-abc123`, parent: `alp-mcp-${process.ppid}-abc123`, other: 'alp-mcp-notapid', near: `alp-mcp-${gone}-abc123x` };
  for (const name of Object.values(names)) await mkdir(path.join(directory, name, 'inner'), { recursive: true });
  assert.equal(reclaimMcpDirectories(directory), 1);
  await assert.rejects(stat(path.join(directory, names.dead)), { code: 'ENOENT' });
  for (const name of [names.mine, names.parent, names.other, names.near]) await stat(path.join(directory, name));
});

test('live.json keeps no client MCP credential; the entry in memory keeps them', async t => {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-live-secrets-'));
  defer(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'live.json');
  const book = createLiveBook(file);
  const entry = {
    assignmentId: 'a1', rootId: 'r', parentId: 'r', callId: 'c', agent: 'peer', project: directory, ancestry: ['r'], runtime: 'claude' as const,
    model: 'sonnet', threadId: randomUUID(), spec: { cwd: directory, mcpServers: HOST }, delegation: true, mode: 'read-only', isolation: 'shared' as const, startedAt: 1, epoch: 'e',
  };
  await book.put(entry);
  const written = await readFile(file, 'utf8');
  assert.equal(written.includes(TOKEN), false);
  assert.deepEqual(JSON.parse(written)[0].spec.mcpServers, { open: HOST.open });
  assert.deepEqual(JSON.parse(written)[0].withheldMcp, ['paseo', 'tool']);
  assert.deepEqual(book.get('a1')!.spec.mcpServers, HOST);
});

test('Claude gets its process MCP servers from a private file, not on its command line', { skip: process.platform === 'win32' && 'runs the stand-in by its shebang' }, async t => {
  const defer = teardown(t);
  const directory = await mkdtemp(path.join(tmpdir(), 'alp-claude-mcp-'));
  defer(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const cwd = path.join(directory, 'project');
  await mkdir(cwd);
  const record = path.join(directory, 'record.jsonl');
  const CLI = fileURLToPath(new URL('./support/recording-claude.js', import.meta.url));
  const transport = new ClaudeTransport(CLI, cwd, { ...process.env, CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), ALP_FAKE_CLAUDE_RECORD: record });
  defer(() => transport.close());
  const mcpServers = { paseo: { url: HOST.paseo.url, http_headers: HOST.paseo.headers }, tool: { command: 'tool', args: ['--serve'], env: HOST.tool.env } };
  await transport.request('thread/start', { cwd, model: 'sonnet', thinking: 'high', sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: 'fixture', mcpServers, dynamicTools: [] });
  let argv: string[] = [];
  for (let i = 0; i < 400 && !argv.length; i++) {
    argv = (await readFile(record, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line)).find(line => line.argv)?.argv ?? [];
    if (!argv.length) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(argv.length, 'Claude started');
  assert.equal(argv.filter(arg => arg.includes(TOKEN)).length, 0, 'no argument holds the token');
  const configs = argv.flatMap((arg, index) => arg === '--mcp-config' ? [argv[index + 1]] : arg.startsWith('--mcp-config=') ? [arg.slice('--mcp-config='.length)] : []);
  assert.equal(configs.length, 1);
  const [file] = configs;
  assert.ok(path.isAbsolute(file));
  assert.match(path.basename(path.dirname(file)), new RegExp(`^alp-mcp-${process.pid}-[A-Za-z0-9]{6}$`), 'the directory names its process');
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700);
  }
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcpServers, {
    paseo: { type: 'http', url: HOST.paseo.url, headers: HOST.paseo.headers },
    tool: { type: 'stdio', command: 'tool', args: ['--serve'], env: HOST.tool.env },
  });
  await transport.close();
  await assert.rejects(stat(file), { code: 'ENOENT' }, 'the file goes with the session');
});
