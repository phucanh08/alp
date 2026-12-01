import { spawn } from 'node:child_process';
import { fstatSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import templates from 'alp:templates';
import { alpHome, daemonPaths, assertPrivateDirectory, PROTOCOL_VERSION, withDaemonLifecycle } from '@anhlp/alp-client/index';
import { attachmentStageDir, createAlpRuntime, reclaimCopies, reclaimMcpDirectories, reclaimWorktrees, setActiveCatalog } from '@anhlp/alp-runtime/index';
import type { LeftWorktree } from '@anhlp/alp-runtime/index';
import { createDaemonServer } from './server.ts';
import { acquireLock, heartbeat, releaseLock, updateLock } from './lock.ts';
import { createStore } from './persistence/store.ts';
import { scrubCommand } from './persistence/scrub-host-secrets.ts';
import { createDiskGuard, guardOutput, isDiskError } from './persistence/disk.ts';
import { readAttachmentConfig } from './attachments/attachments.ts';
import { validateUserSettings } from '@anhlp/alp-core/validation';
import { clearRestoredMarker, readRestoredMarker, recoverInterruptedRestore } from '@anhlp/alp-core/backup';
import { migrateState } from '@anhlp/alp-core/migrations';
import { createLogger } from '@anhlp/alp-core/log';
import { createModelCatalog } from './catalog/model-catalog.ts';
import { selfCommand, selfEntry } from '@anhlp/alp-core/packaged';

declare const __ALP_VERSION__: string;
const VERSION = typeof __ALP_VERSION__ === 'string' ? __ALP_VERSION__ : '0.0.0-dev';
const LOG_BYTES = 10 * 1024 * 1024;
const LOG_FILES = 3;
const log = createLogger({ component: 'alpd' });

/** Why reclaimWorktrees left a directory in $ALP_HOME/worktrees, for the `worktree.left` line. */
const LEFT_REASONS: Record<LeftWorktree['reason'], (entry: LeftWorktree) => string> = {
  invalid: () => 'it is not a working git worktree (its git metadata is missing or broken)',
  'not-linked': () => 'it is a git repository of its own, not a worktree of one',
  'other-branch': entry => entry.branch ? `it is on branch ${entry.branch}, not its alp branch` : 'its HEAD is detached, so no branch holds its work',
  'commit-failed': entry => `its work could not be committed${entry.detail ? ` (${entry.detail})` : ''}`,
  uncommitted: () => 'it still has changes that are not committed',
  'ignored-files': entry => entry.files?.length
    ? `its work is committed to ${entry.branch}, but it holds ignored files that exist nowhere else: ${entry.files.join(', ')}`
    : `its ignored files could not be checked${entry.detail ? ` (${entry.detail})` : ''}`,
};

async function rotate(log: string) {
  const size = await stat(log).then(info => info.size, () => 0);
  if (size < LOG_BYTES) return;
  for (let index = LOG_FILES - 1; index >= 1; index--) {
    await rename(index === 1 ? log : `${log}.${index - 1}`, `${log}.${index}`).catch(() => {});
  }
}

/** What a detached alpd that failed to start tells its launcher over IPC. */
type StartupFailure = { code: string; message: string };

/** alpd failed to start and said why; the launcher reports it with alpd's own code. */
class ChildStartupError extends Error {
  declare readonly failure: StartupFailure;
  constructor(failure: StartupFailure, exit: number | string | null) {
    super(`alpd exited during startup (${exit}): ${failure.message}`);
    this.failure = failure;
  }
}

/** The launcher owns its detached child until that child acknowledges readiness or exits.
 * A ready lock belonging to some other process cannot settle this launch.
 */
async function detach(home: string) {
  await assertPrivateDirectory(home, { create: true });
  const { log } = daemonPaths(home);
  await assertPrivateDirectory(path.dirname(log), { create: true });
  await rotate(log);
  const output = await open(log, 'a', 0o600);
  const self = selfCommand('daemon', { script: fileURLToPath(import.meta.url) });
  const child = spawn(self.command, self.args, {
    detached: true,
    stdio: ['ignore', output.fd, output.fd, 'ipc'],
    env: process.env,
    windowsHide: true,
  });
  await output.close();
  await new Promise<void>((resolve, reject) => {
    const requested = Number(process.argv.find(arg => arg.startsWith('--startup-timeout='))?.split('=')[1]);
    const timeoutMs = Number.isFinite(requested) && requested > 0 ? requested : 15_000;
    let timedOut = false;
    let force: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      force = setTimeout(() => child.kill('SIGKILL'), 1_000);
    }, timeoutMs);
    child.once('error', error => { clearTimeout(timer); clearTimeout(force); reject(error); });
    // Why alpd failed, from alpd itself: on a full disk its log line may never reach the log.
    let failed: StartupFailure | undefined;
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(force);
      reject(timedOut ? new Error(`alpd startup timed out after ${timeoutMs} ms`)
        : failed ? new ChildStartupError(failed, code ?? signal)
        : new Error(`alpd exited during startup (${code ?? signal})`));
    });
    child.on('message', (message: any) => {
      if (message?.type === 'alpd.failed' && typeof message.code === 'string' && typeof message.message === 'string') { failed = { code: message.code, message: message.message }; return; }
      if (message !== 'alpd.ready' || timedOut) return;
      clearTimeout(timer);
      child.disconnect();
      child.unref();
      resolve();
    });
  });
}

/**
 * Under a service manager (ALPD §37), which holds alpd's stdout open: alpd rotates its
 * log at start as the detached launcher does, then writes its output there itself. The
 * manager's own file keeps only what Node prints when it dies.
 */
async function serviceLog(home: string, onError: (error: unknown) => void) {
  await assertPrivateDirectory(home, { create: true });
  const { log } = daemonPaths(home);
  await assertPrivateDirectory(path.dirname(log), { create: true });
  await rotate(log);
  const fd = openSync(log, 'a', 0o600);
  for (const stream of [process.stdout, process.stderr]) {
    stream.write = ((chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
      try { if (typeof chunk === 'string') writeSync(fd, chunk); else writeSync(fd, chunk); } catch (error) { onError(error); }
      const done = typeof encoding === 'function' ? encoding : callback;
      if (typeof done === 'function') done();
      return true;
    }) as typeof stream.write;
  }
}

/**
 * The user's alpd settings in $ALP_HOME/settings.json; none when it is missing.
 * Invalid settings are logged and alpd starts with the defaults, so a typo never
 * keeps it from running; alp doctor reports them too.
 */
async function userSettings(home: string): Promise<any> {
  const file = path.join(home, 'settings.json');
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { return {}; }
  try { return validateUserSettings(JSON.parse(text), file); }
  catch (error: any) {
    log.warn(`ignoring ${file}: ${error?.message ?? error}`, { code: 'ALP_SETTINGS_INVALID' });
    return {};
  }
}

/** What a running alpd keeps in state/alpd.running; `stopping` once it was asked to stop. */
type Marker = { pid?: number; startedAt?: string; groupLeader?: boolean; stopping?: string };

/**
 * How the previous alpd ended (ALPD §31). A running alpd keeps a marker file and
 * touches it with its heartbeat; a clean stop removes it last. A marker found at
 * start means the previous alpd did not reach the end of a stop:
 * - without `stopping`, it crashed, around the marker's last touch;
 * - with `stopping`, it was asked to stop and went before it had finished (its own exit
 *   timer, or a service manager that stopped waiting). That is a restart, not a crash, to
 *   the sessions it left (t-11c7); what it left running is stopped all the same (`left`).
 * `restore` puts the marker back as it was found: a start that fails must not leave its own
 * marker for the next start to read as a crash of an alpd that never ran.
 */
async function previousExit(marker: string): Promise<{ exit: { kind: 'clean' | 'crash'; at?: string }; cutShort?: string; left?: Marker; restore: () => Promise<void> }> {
  const info = await stat(marker).catch(() => undefined);
  if (!info) return { exit: { kind: 'clean' }, restore: () => unlink(marker).catch(() => {}) };
  const raw = await readFile(marker, 'utf8').catch(() => undefined);
  let left: Marker | undefined;
  try { const parsed = raw === undefined ? undefined : JSON.parse(raw); if (parsed && typeof parsed === 'object') left = parsed; } catch {}
  const restore = async () => {
    await writeFile(marker, raw ?? '{}', { mode: 0o600 }).catch(() => {});
    await utimes(marker, info.atime, info.mtime).catch(() => {});
  };
  if (typeof left?.stopping === 'string') return { exit: { kind: 'clean' }, cutShort: left.stopping, left, restore };
  return { exit: { kind: 'crash', at: info.mtime.toISOString() }, ...(left ? { left } : {}), restore };
}

/** Whether a process group `id` exists; on POSIX a pid is never reused while its group lives. */
function groupAlive(id: number) {
  try { process.kill(-id, 0); return true; } catch (error: any) { return error?.code === 'EPERM'; }
}

/** alpd leads its own process group when started detached or by a service manager. */
const leadsGroup = () => process.platform !== 'win32' && groupAlive(process.pid);

/**
 * Stops what a crashed alpd left running (ALPD §66): its provider processes normally exit
 * when their stdin closes, but a stuck one, or a command an agent started, can outlive it.
 * They stay in the crashed alpd's process group, so alpd ends that group when the crashed
 * one led its group and this one leads its own (so it is not a member). Not on Windows.
 */
async function stopLeftovers(previous: { pid?: number; groupLeader?: boolean } | undefined) {
  const pid = previous?.pid;
  if (!previous?.groupLeader || !Number.isSafeInteger(pid) || pid === process.pid || !leadsGroup() || !groupAlive(pid!)) return;
  log.warn(`stopping processes the previous alpd (pid ${pid}) left running`, { code: 'ALP_LEFTOVER_PROCESSES', previousPid: pid });
  const signal = (name: NodeJS.Signals) => { try { process.kill(-pid!, name); } catch {} };
  signal('SIGTERM');
  for (let waited = 0; waited < 3000 && groupAlive(pid!); waited += 50) await new Promise(resolve => setTimeout(resolve, 50));
  if (groupAlive(pid!)) signal('SIGKILL');
}

/** Where start-up stands, so a failure says which step it stopped at. */
type Phase = 'home' | 'lock' | 'state' | 'recovery' | 'listen' | 'ready';
let phase: Phase = 'home';
const STARTUP_CODES = { home: 'ALP_HOME_UNUSABLE', lock: 'ALP_LOCK_FAILED', state: 'ALP_STATE_UNUSABLE', recovery: 'ALP_STARTUP_FAILED', listen: 'ALP_IPC_LISTEN_FAILED', ready: 'ALP_STARTUP_FAILED' } as const;

/**
 * Before anything reads or writes the state (ALPD §68): a restore cut short is settled, a
 * state of a newer schema is refused untouched, an older one is migrated forward, and a
 * restore's marker says to continue no work by itself this time; it is cleared once alpd is
 * ready, so a start that fails keeps it for the next.
 */
async function openState(home: string) {
  const settled = await recoverInterruptedRestore(home);
  if (settled) log.warn(`a restore from ${settled.file} was cut short and has been ${settled.outcome}`, { code: 'ALP_RESTORE_SETTLED', outcome: settled.outcome });
  const migrated = await migrateState(home, { by: `alpd ${VERSION}`, log });
  for (const step of migrated.steps) log.info(`state migrated from schema ${step.from} to ${step.to} (${step.name}); the state before it is in ${step.backup}`, { code: 'ALP_STATE_MIGRATED', from: step.from, to: step.to, migration: step.name });
  const restored = await readRestoredMarker(home);
  if (restored) log.info(`state restored${restored.from ? ` from ${restored.from}` : ''}; sessions that were working wait for the user`, { code: 'ALP_STATE_RESTORED' });
  return { restored: !!restored };
}

async function run(home: string) {
  await assertPrivateDirectory(home, { create: true });
  phase = 'lock';
  const { socket } = daemonPaths(home);
  let lock;
  try {
    lock = await acquireLock(home, { version: VERSION, protocolVersion: PROTOCOL_VERSION, socket });
  } catch (error: any) {
    // Under a service manager, another alpd serving this home is no failure to retry.
    if (process.argv.includes('--service') && /already running|ALP is busy/.test(error?.message ?? '')) {
      log.info(`${error.message}; this one exits`, { code: 'ALP_LOCK_HELD' });
      process.exit(0);
    }
    throw error;
  }
  phase = 'state';
  let opened;
  try {
    opened = await openState(home);
  } catch (error) {
    await releaseLock(home);
    throw error;
  }
  phase = 'recovery';
  // First: nothing a crashed alpd left running may still write while this one recovers.
  const marker = path.join(home, 'state', 'alpd.running');
  const previous = await previousExit(marker);
  const exit = previous.exit;
  if (exit.kind === 'crash') log.warn(`the previous alpd stopped unexpectedly around ${exit.at}`, { code: 'ALP_PREVIOUS_CRASH', at: exit.at });
  else if (previous.cutShort) log.warn(`the previous alpd was asked to stop at ${previous.cutShort} and went before it had finished stopping`, { code: 'ALP_PREVIOUS_STOP_CUT_SHORT', at: previous.cutShort });
  // Either way it did not end its sessions itself.
  if (previous.left) await stopLeftovers(previous.left);
  await mkdir(path.dirname(marker), { recursive: true, mode: 0o700 });
  const own: Marker = { pid: process.pid, startedAt: new Date().toISOString(), groupLeader: leadsGroup() };
  await writeFile(marker, JSON.stringify(own), { mode: 0o600 });
  // Until alpd listens, a failure puts back what was found: this start then never ran (t-11c7).
  restoreMarker = previous.restore;
  const runLogDir = process.env.ALP_RUN_LOG_DIR || path.join(home, 'runs');
  const worktreeDir = path.join(home, 'worktrees');
  // Worktrees of assignments a crash interrupted: their work goes to their branches. What
  // reclaim leaves in place stays in $ALP_HOME/worktrees until the user looks: say where and why.
  const reclaimed = await reclaimWorktrees(worktreeDir).catch(() => ({ kept: [] as string[], left: [] }));
  for (const branch of reclaimed.kept) log.info(`kept interrupted work on branch ${branch}`, { event: 'worktree.kept', branch });
  for (const entry of reclaimed.left) {
    log.warn(`left worktree ${entry.path} in place: ${LEFT_REASONS[entry.reason](entry)}`, {
      event: 'worktree.left', path: entry.path, reason: entry.reason,
      ...(entry.branch ? { branch: entry.branch } : {}), ...(entry.detail ? { detail: entry.detail } : {}), ...(entry.files ? { files: entry.files } : {}),
    });
  }
  // Review copies of interrupted assignments hold nothing to keep.
  const copyDir = path.join(home, 'copies');
  await reclaimCopies(copyDir).catch(() => 0);
  // Claude MCP configuration files (credentials) a crashed alpd left in the temporary directory (t-c212).
  reclaimMcpDirectories();
  // Requested starts lift the existing hold before launching. Never erase a stop
  // published while this daemon was starting.
  const settings = await userSettings(home);
  const runtime = createAlpRuntime({
    templates, runLogDir, worktreeDir, copyDir, boardDir: path.join(home, 'boards'), libraryDir: home,
    // Read-only copies of attached files for the sessions' tools (§12.6); not on Windows, as the store.
    ...(process.platform !== 'win32' ? { attachmentStageDir: attachmentStageDir(home) } : {}),
    assignmentResultFile: path.join(home, 'state', 'assignment-results.json'), recallFile: path.join(home, 'state', 'recall.json'), pauseFile: path.join(home, 'state', 'pause.json'), liveFile: path.join(home, 'state', 'live.json'), approvalFile: path.join(home, 'state', 'approvals.json'),
    autoResume: settings?.limits?.autoResume !== false, recoveryResume: settings?.recovery?.autoResume !== false && !opened.restored, previousExit: exit,
    // Pause, live, recall and result writes the disk refused hold work at once, not at the next check (t-e80a).
    onWriteError: error => diskReport(error),
  });
  // A full disk pauses ALP's work instead of stopping alpd (t-2831).
  const disk = createDiskGuard({ home, runtime, log, ...(Number(process.env.ALP_DISK_CHECK_MS) > 0 ? { intervalMs: Number(process.env.ALP_DISK_CHECK_MS) } : {}) });
  diskReport = error => { disk.report(error); };
  const store = createStore(path.join(home, 'state'), { onWriteError: error => { disk.report(error); } });
  let stopping: Promise<void> | undefined;
  const shutdown = (code = 0) => {
    stopping ??= (async () => {
      // A stop that was asked for says so in the marker before anything can hold it up: if alpd goes before
      // the end (the timer below, a service manager that stops waiting), the next alpd reads a stop cut
      // short, not a crash (t-11c7). A stop after a fatal error (code 1) is not one that was asked for.
      if (code === 0) try { writeFileSync(marker, JSON.stringify({ ...own, stopping: new Date().toISOString() }), { mode: 0o600 }); } catch {}
      const force = setTimeout(() => process.exit(code), STOP_TIMEOUT_MS);
      force.unref();
      clearInterval(beat);
      disk.stop();
      // Stops the timer and listeners now; its promise settles once the cache writes under way are done.
      const catalogStopped = modelCatalog?.stop().catch(() => {});
      await server.close().catch(() => {});
      await runtime.shutdown().catch(() => {});
      await store.flush();
      // Before the lock goes, so the next alpd never writes the cache beside this one (t-5294.2). Bounded:
      // stop() also waits for a provider probe under way. Past 2 s alpd stops anyway; the write is a
      // temporary file and a rename, so the cache keeps its previous content and a stray .tmp may remain.
      if (catalogStopped) await Promise.race([catalogStopped, new Promise(resolve => setTimeout(resolve, 2_000).unref())]);
      // Last: what remains is a clean stop.
      await unlink(marker).catch(() => {});
      await releaseLock(home);
      log.info('alpd stopped', { event: 'stopped', exitCode: code });
      process.exit(code);
    })();
    return stopping;
  };
  // The operator may lower the attachment limits (never raise them): <ALP_HOME>/attachments.json.
  const attachmentConfig = await readAttachmentConfig(home);
  for (const problem of attachmentConfig.problems) log.warn(problem, { code: 'ALP_ATTACHMENT_CONFIG' });
  // The live model catalog (t-e5ee): static rows at once, provider lists in the background, every 6 h.
  // ALP_MODEL_CATALOG=static keeps the static rows only (tests, offline hosts).
  // ACP providers (t-d0b0) are listed from providers/<id>.json without starting any; one is probed only on
  // catalog.refresh or when the user enables it, and learns its models from its first session otherwise.
  const modelCatalog = process.env.ALP_MODEL_CATALOG === 'static' ? undefined : createModelCatalog(home);
  setActiveCatalog(modelCatalog);
  void modelCatalog?.start().catch(() => {});
  // Recovery waits for the endpoint: a start that fails to listen has then settled nothing (t-11c7).
  const server = createDaemonServer({ runtime, socketPath: socket, version: VERSION, store, runLogDir, previousExit: exit, home, templates, attachmentOptions: { limits: attachmentConfig.limits }, modelCatalog, restoreOnListen: true, onShutdown: () => void shutdown() });
  const beat = setInterval(() => {
    void heartbeat(home).then(owned => { if (!owned) void shutdown(1); });
    const now = new Date();
    void utimes(marker, now, now).catch(() => {});
  }, 30_000);
  beat.unref();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void shutdown());
  // A write the disk refused is no reason to stop: the disk guard pauses work until it takes writes again.
  process.on('uncaughtException', error => { if (disk.report(error)) return; log.error('uncaught exception; alpd stops', { code: 'ALP_FATAL', error }); void shutdown(1); });
  process.on('unhandledRejection', error => { if (disk.report(error)) return; log.error('unhandled rejection; alpd stops', { code: 'ALP_FATAL', error }); void shutdown(1); });
  phase = 'listen';
  try {
    await server.listen();
  } catch (error) {
    await releaseLock(home);
    throw error;
  }
  phase = 'ready';
  // It listens: from here the marker is this alpd's, whatever follows.
  restoreMarker = undefined;
  // Web app and relay are owned by the optional Paseo integration process.
  await updateLock(home, { ...lock, ready: true });
  // Clients that cannot locate alpd themselves (the Paseo plugin) start it from here next time.
  const { install } = daemonPaths(home);
  await writeFile(`${install}.tmp`, JSON.stringify({ entry: selfEntry(fileURLToPath(import.meta.url)), version: VERSION }), { mode: 0o600 })
    .then(() => rename(`${install}.tmp`, install))
    .catch(error => log.warn('could not record alpd\'s location', { code: 'ALP_INSTALL_RECORD_FAILED', error }));
  if (opened.restored) await clearRestoredMarker(home).catch(error => log.warn('could not clear the restore marker', { code: 'ALP_STATE_RESTORED', error }));
  disk.start();
  if (process.connected) process.send?.('alpd.ready');
  log.info(`alpd ${VERSION} ready on ${socket} (pid ${process.pid})`, { event: 'ready', version: VERSION, pid: process.pid });
}

/** Why a start-up write failed on a disk that takes none, and what helps. */
function diskStartupReason(error: any, home: string) {
  let current = error;
  for (let depth = 0; current && depth < 4 && !['ENOSPC', 'EDQUOT', 'EROFS'].includes(current.code); depth++) current = current.cause;
  const what = current?.code === 'EROFS' ? 'the disk is read-only' : current?.code === 'EDQUOT' ? 'the disk quota is used up' : 'the disk is full';
  return `${what} (${current?.code}${current?.path ? ` writing ${current.path}` : ''}); free space on the disk that holds ${home}, then start alpd again`;
}

const home = alpHome();
/**
 * How long a stop may take before alpd exits anyway: 10 s. ALP_STOP_TIMEOUT_MS sets another whole number of
 * milliseconds, from 100 to 600000: tests shorten it, a host whose disk is slow may lengthen it. Any other
 * value is ignored and said so, so a mistyped one cannot cut every stop short.
 */
function stopTimeout(value = process.env.ALP_STOP_TIMEOUT_MS) {
  if (value === undefined || value === '') return 10_000;
  const ms = /^\d+$/.test(value) ? Number(value) : NaN;
  if (Number.isSafeInteger(ms) && ms >= 100 && ms <= 600_000) return ms;
  log.warn(`ignoring ALP_STOP_TIMEOUT_MS=${value}: it takes a whole number of milliseconds from 100 to 600000; alpd keeps 10000`, { code: 'ALP_STOP_TIMEOUT_INVALID' });
  return 10_000;
}
const STOP_TIMEOUT_MS = stopTimeout();
/** Puts the previous alpd's marker back while this start has not reached listening; see previousExit. */
let restoreMarker: (() => Promise<void>) | undefined;
/** Where a failed write to alpd's own output goes once the disk guard exists. */
let diskReport = (_error: unknown) => {};
// Before anything logs: a log write the full disk refused must not end alpd (t-2831).
guardOutput(error => { if (isDiskError(error)) diskReport(error); }, { fstatSync, writeSync });
// `alp daemon scrub-secrets` (t-230b) runs this script for its one-off repair, with alpd's lock taken for it: no alpd starts.
if (process.argv.includes('--scrub-host-secrets')) await scrubCommand(home, process.argv.slice(2));
else try {
  if (process.argv.includes('--detach')) await detach(home);
  else {
    // A direct foreground/login invocation is an explicit start. Do this before
    // admission registration, so a stop published during startup is preserved.
    if (!process.connected) await unlink(path.join(home, 'state', 'alpd.held')).catch(() => {});
    if (process.argv.includes('--service')) await serviceLog(home, error => { if (isDiskError(error)) diskReport(error); });
    if (process.connected) await run(home);
    else {
      // Retain admission through readiness even if the requesting service client
      // times out. An invocation without a requester (including login) is explicit.
      await withDaemonLifecycle(home, 'start', async () => {
        await run(home);
      }, { joinStart: true });
    }
  }
} catch (error: any) {
  // The launcher of a detached alpd that failed: alpd's own reason and code, which its log may lack.
  if (error instanceof ChildStartupError) {
    log.error(error.message, { code: error.failure.code, phase: 'home' });
    process.exit(1);
  }
  // The log says where start-up stopped; alp doctor reads it from there.
  const stoppedIn = phase as Phase;
  // Before anything else can fail: the next start reads how the alpd before this one ended, not this failure.
  await restoreMarker?.();
  // A full disk is named as such (t-e80a): alpd cannot take its lock or write its marker, and
  // nothing but freeing space helps. The lock stays exclusive; alpd only says why it stopped.
  const disk = isDiskError(error);
  // Opening the state fails with the state's own code (a newer schema, a failed migration).
  const code = disk ? 'ALP_DISK_FULL'
    : /already running|ALP is busy/.test(error?.message ?? '') ? 'ALP_LOCK_HELD'
    : stoppedIn === 'state' && typeof error?.code === 'string' && /^[A-Z_]+$/.test(error.code) ? `ALP_${error.code}` : STARTUP_CODES[stoppedIn];
  const step = { home: 'preparing its home', lock: 'taking its lock', state: 'opening its state', recovery: 'recovering earlier work', listen: 'opening its IPC endpoint', ready: 'finishing start-up' }[stoppedIn];
  const message = `alpd failed to start while ${step}${disk ? `: ${diskStartupReason(error, home)}` : stoppedIn === 'state' ? `: ${error?.message ?? error}` : ''}`;
  log.error(message, { code, phase: stoppedIn, error });
  // A detached alpd tells its launcher too, which passes it to the client that started it.
  if (process.connected) await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 1_000);
    try { process.send!({ type: 'alpd.failed', code, message }, () => { clearTimeout(timer); resolve(); }); } catch { clearTimeout(timer); resolve(); }
  });
  process.exit(1);
}
