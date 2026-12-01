// t-c212: giving a reopened root its client's MCP servers back. A failed restore leaves the record as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionHandlers } from '../dist/sessions/rpc/handlers.js';

const TOKEN = 'FAKE0000000000000000tc212';
const HOST = { paseo: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${TOKEN}` } } };

/** session.create's handler on a live root `ses_root`, with a runtime whose restore does what `restore` says. */
function handlers(restore: () => Promise<string[]>) {
  const record: any = { id: 'ses_root', rootId: 'ses_root', spec: { cwd: '/p', mcpServers: {} }, withheldMcp: ['paseo'] };
  const puts: any[] = [];
  const calls: unknown[][] = [];
  const noop = () => {};
  const context: any = {
    runtime: {
      snapshot: (id: string) => id === 'ses_root' ? { id, agent: 'main', projectRoot: '/p' } : undefined,
      restoreHostServers: (...args: unknown[]) => { calls.push(args); return restore(); },
    },
    store: { rememberSecrets: noop, put: async (value: any) => { puts.push(structuredClone(value)); } },
    records: new Map([['ses_root', record]]),
    recovering: new Map(), holds: new Map(),
    refuseFenced: noop, attach: noop, announce: noop,
  };
  const create = createSessionHandlers(context)['session.create' as keyof ReturnType<typeof createSessionHandlers>] as any;
  const open = () => create({ agent: undefined }, { sessionId: 'ses_root', spec: { cwd: '/p', mcpServers: HOST }, resume: true });
  return { open, record, puts, calls };
}

test('a reopened root whose restore throws keeps naming its withheld servers, and the next reopening tries again', async () => {
  let fail = true;
  const { open, record, puts, calls } = handlers(async () => { if (fail) throw new Error('runtime gone'); return ['ses_root']; });
  const first = await open();
  assert.equal(first.attached, true);
  assert.deepEqual(record.withheldMcp, ['paseo'], 'the record still names the server');
  assert.deepEqual(record.spec.mcpServers, {}, 'the record\'s spec did not get it');
  assert.equal(puts.length, 0, 'nothing was written');
  fail = false;
  await open();
  assert.equal(calls.length, 2, 'the second reopening tried again');
  assert.equal(record.withheldMcp, undefined);
  assert.deepEqual(Object.keys(record.spec.mcpServers), ['paseo']);
  assert.equal(puts.length, 1);
});
