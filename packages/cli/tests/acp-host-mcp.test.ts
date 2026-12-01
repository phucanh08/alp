// t-c212: alpd never writes the editor's MCP credentials to disk, so `alp acp` gives the editor's
// servers back when the editor loads a root alpd still runs (perhaps reopened after a restart):
// session.create with resume, which alpd answers by restoring what it withheld. A closed root gets
// them when it reopens on its next prompt. An alpd stand-in records the requests; a fake token only.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as acp from '@agentclientprotocol/sdk';
import { createAcpAgent } from '../dist/acp/agent.js';
import { teardown } from '../../../test/support/teardown.ts';

// `any`: the stand-in answers alpd's JSON-RPC methods with the fields the agent reads.
type Json = any;
const TOKEN = 'FAKE0000000000000000tc212';
const CWD = '/tmp/alp-acp-host-mcp-project';

/** An editor talking to `alp acp`, whose alpd answers `session.get` with a root in `status`. */
function editor(t: Parameters<typeof teardown>[0], status: string) {
  const requests: Array<{ method: string; params: Json }> = [];
  const logged: string[] = [];
  const alpd = {
    async request(method: string, params: Json) {
      requests.push({ method, params });
      if (method === 'session.get') return { session: { id: params.sessionId, projectRoot: CWD, status, agent: 'main', runtime: 'claude', model: 'sonnet', mode: 'full-access', thinking: 'medium', workflow: { mode: 'pho' } } };
      return {};
    },
    onEvent() {},
    onClose() {},
    close() {},
  };
  const up = new TransformStream();
  const down = new TransformStream();
  createAcpAgent({ version: 'test', connect: async () => alpd as Json, log: (_message, fields) => { if (fields?.code) logged.push(fields.code); } }).connect(acp.ndJsonStream(down.writable, up.readable));
  const connection = acp.client({ name: 'editor' }).onNotification('session/update', () => {}).connect(acp.ndJsonStream(up.writable, down.readable));
  teardown(t)(() => connection.close());
  return { agent: connection.agent, requests, logged };
}

const servers = [{ type: 'http' as const, name: 'paseo', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }] }];

test('loading a root alpd runs gives the editor\'s MCP servers back to it', async t => {
  const { agent, requests } = editor(t, 'idle');
  await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  await agent.request('session/load', { sessionId: 'ses_live', cwd: CWD, mcpServers: servers });
  const created = requests.filter(entry => entry.method === 'session.create');
  assert.equal(created.length, 1);
  assert.equal(created[0].params.sessionId, 'ses_live');
  assert.equal(created[0].params.resume, true);
  assert.deepEqual(created[0].params.spec.mcpServers, { paseo: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } } });
  assert.ok(requests.findIndex(entry => entry.method === 'session.attach') < requests.findIndex(entry => entry.method === 'session.create'), 'after the history is replayed');
});

test('loading a closed root sends nothing yet; one without MCP servers sends nothing', async t => {
  const closed = editor(t, 'closed');
  await closed.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  await closed.agent.request('session/load', { sessionId: 'ses_closed', cwd: CWD, mcpServers: servers });
  assert.equal(closed.requests.filter(entry => entry.method === 'session.create').length, 0);
  const plain = editor(t, 'idle');
  await plain.agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  await plain.agent.request('session/load', { sessionId: 'ses_plain', cwd: CWD, mcpServers: [] });
  assert.equal(plain.requests.filter(entry => entry.method === 'session.create').length, 0);
});

test('a failure to give them back is logged, and the load still succeeds', async t => {
  const { agent, requests, logged } = editor(t, 'running');
  const original = requests.push.bind(requests);
  requests.push = (entry: { method: string; params: Json }) => { if (entry.method === 'session.create') throw new Error('alpd refused'); return original(entry); };
  await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  await agent.request('session/load', { sessionId: 'ses_fail', cwd: CWD, mcpServers: servers });
  assert.deepEqual(logged, ['ALP_ACP_MCP_RESTORE_FAILED']);
});
