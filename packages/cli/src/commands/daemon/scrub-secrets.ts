import { parseArgs } from 'node:util';
import { acquireDaemonLock, alpHome, assertPrivateDirectory, daemonPaths, lockAlive, readLock, releaseDaemonLock, PROTOCOL_VERSION } from '@anhlp/alp-client/index';
import { daemonHeld, holdDaemon, releaseHold } from '@anhlp/alp-client/supervise';
import { UsageError } from '../_shared/usage.ts';
import { runRole } from '../_shared/run-role.ts';
import { DAEMON_SCRIPT } from '../../paths.ts';

declare const __ALP_VERSION__: string;
const VERSION = typeof __ALP_VERSION__ === 'string' ? __ALP_VERSION__ : 'dev';

/**
 * `alp daemon scrub-secrets [--apply] [--json] [--values-file FILE]` (t-230b): the one-off repair of
 * an ALP home written before t-c212, which kept the client's MCP credentials in session records,
 * live.json and timelines. It refuses while alpd runs for this home (a running alpd of an earlier
 * version writes them again), and takes alpd's lock for the repair, as alp backup does (ALPD §68),
 * so no alpd starts meanwhile. Without --apply it only reports. The repair itself is alpd's code
 * (`persistence/scrub-host-secrets.ts`), run in this process through alpd's script.
 */
export async function scrubSecrets(args: string[], { script = DAEMON_SCRIPT }: { script?: string } = {}) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { apply: { type: 'boolean' }, json: { type: 'boolean' }, 'values-file': { type: 'string' } } });
  if (positionals.length) throw new UsageError();
  const home = alpHome();
  await assertPrivateDirectory(home, { create: false });
  const current = await readLock(home);
  // lockAlive() is false for a missing lock, so `current!` is the live lock.
  if (lockAlive(current)) throw new Error(current!.maintenance ? `alp ${current!.maintenance} already runs (pid ${current!.pid})` : `alpd is running (pid ${current!.pid}); stop it first with alp daemon stop, then run alp daemon scrub-secrets again`);
  const wasHeld = await daemonHeld(home);
  await holdDaemon(home, 'alp daemon scrub-secrets');
  try {
    await acquireDaemonLock(home, { version: VERSION, protocolVersion: PROTOCOL_VERSION, socket: daemonPaths(home).socket, maintenance: 'daemon scrub-secrets' }); // SCRUB_MAINTENANCE in alpd's scrub-host-secrets.ts
    try {
      await runRole('daemon', script, ['--scrub-host-secrets', ...(values.apply ? ['--apply'] : []), ...(values.json ? ['--json'] : []), ...(values['values-file'] !== undefined ? [`--values-file=${values['values-file']}`] : [])]);
    } finally { await releaseDaemonLock(home); }
  } finally {
    if (!wasHeld) await releaseHold(home);
  }
}
