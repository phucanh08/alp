import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { optionalRead, claudeUsage, claudeAccount } from '../runtime-context.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { claudeToolDetail, resultText } from '../../tools/tool-detail.ts';
import { isScript, nativeDaemon, nodeExecutable } from '@anhlp/alp-core/packaged';
import { claudeSandboxAvailable } from '@anhlp/alp-core/sandbox';
import { toolShapes } from './claude-tool-shapes.ts';
export { toolShapes } from './claude-tool-shapes.ts';
import { type PermissionAnswer, type PermissionRules, claudePermissionMode, claudePermissions } from './claude-permissions.ts';
export { tokenSocketFallback, credentialPaths, credentialDenials, caseInsensitive, namesCredential, claudePermissionMode, claudePermissions } from './claude-permissions.ts';
export type { PermissionRequest, PermissionAnswer } from './claude-permissions.ts';
import { ALP_HANDLED_COMMANDS, SKILL_PLUGIN, customClearAliases, skillPlugin } from './claude-commands.ts';
export { SKILL_PLUGIN, customClearAliases, nativeCommandRefusal, skillPlugin } from './claude-commands.ts';

// Keep the Claude SDK behind the runtime boundary. Paseo inspects static
// imports while compiling plugin entrypoints, including their declaration
// graph; the SDK is a daemon-only optional runtime dependency.
// The native alpd (t-81b0.9) carries the SDK inside its executable: there is no node_modules to import
// it from by name, so its entry registers it.
const CLAUDE_SDK = ['@anthropic-ai', 'claude-agent-sdk'].join('/');
const claudeSdk = (): Promise<any> => nativeDaemon()?.modules.claudeAgentSdk?.() ?? import(CLAUDE_SDK);
/**
 * A JavaScript `claude` (a test's fake, an npm install's cli.js) runs under Node. The SDK would pick
 * `bun` inside the native alpd, so name the Node there.
 */
// The SDK treats .js/.mjs/.cjs/.ts/.tsx/.jsx as scripts.
const scriptExecutable = (command: string): { executable?: any } => nativeDaemon() && (isScript(command) || /\.(ts|tsx|jsx)$/i.test(command)) ? { executable: nodeExecutable() } : {};

type SDKUserMessage = any;
type SDKMessage = any;
type ClaudeQuery = AsyncGenerator<SDKMessage, void> & {
  supportedModels(): Promise<Array<{ value: string; displayName: string; description: string; supportedEffortLevels?: string[] }>>;
  supportedCommands(): Promise<Array<{ name: string; description: string; argumentHint?: string; builtin?: boolean }>>;
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options: { skipBehaviors: boolean }): Promise<any>;
  accountInfo(): Promise<{ email?: string }>;
  getContextUsage(options: { detail: 'summary' | 'full' }): Promise<any>;
  interrupt(): Promise<unknown>;
  setPermissionMode(mode: 'default' | 'acceptEdits' | 'bypassPermissions'): Promise<void>;
  setMcpServers(servers: Record<string, unknown>): Promise<{ added: string[]; removed: string[]; errors: Record<string, string> }>;
  close(): void;
  initializationResult?(): Promise<unknown>;
};

type Listener = (method: string, params: any) => void;
type RequestHandler = (method: string, params: any) => Promise<unknown>;

type NativeConfig = {
  cwd: string;
  model: string;
  sandbox: string;
  developerInstructions: string;
  mcpServers: Record<string, any>;
  thinking: string;
  dynamicTools: Array<{
    name: string;
    description: string;
  }>;
  ephemeral?: boolean;
  threadId?: string;
  /** The session's permission profile: rules Claude enforces itself, in every permission mode. */
  permissions?: PermissionRules | null;
  /** The OS sandbox for Bash, when ALP chose one. */
  floor?: 'read-only' | 'workspace-write';
  /** The context window the session works in before Claude compacts it, in tokens; absent: the model's (ALPD §57). */
  context?: number;
  /** The agent's skills, each a SKILL.md, loaded as Claude Code skills alp:<name> (ALPD §59). */
  skills?: Array<{ name: string; path: string }>;
};

/** Whether Claude Code can sandbox Bash here; core holds it so `alp doctor` shares it (t-b156). */
export { claudeSandboxAvailable };

/** One turn-input part as Claude's: text, or a data-URL image as a base64 image block. */
/**
 * The context window of the model a Claude session runs, from a result's modelUsage (t-55bb.1):
 * the entry keyed by, or priced as, one of the session's model names (the init message's, then the
 * configured one). modelUsage lists every model the query called, a subagent's too, so no other
 * entry is the session's window; without a match there is none.
 */
function sessionModelWindow(modelUsage: unknown, models: Array<string | undefined>): number | undefined {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined;
  const entries = Object.entries(modelUsage as Record<string, any>);
  const bare = (name: string) => name.replace(/\[[^\]]*\]$/, '');
  for (const model of models) {
    if (!model) continue;
    const entry = entries.find(([key, value]) => key === model || bare(key) === bare(model) || value?.canonicalModel === bare(model))?.[1];
    const window = entry?.contextWindow;
    if (typeof window === 'number' && Number.isFinite(window) && window > 0) return window;
  }
  return undefined;
}

export function claudeContent(part: any) {
  const image = part?.type === 'image' && typeof part.url === 'string' ? /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.url) : null;
  if (part?.type === 'image' && !image) throw new Error('Claude takes images as inline base64 PNG, JPEG, GIF or WebP only');
  return image ? { type: 'image', source: { type: 'base64', media_type: image[1], data: image[2] } } : { type: 'text', text: part.text };
}

class InputQueue implements AsyncIterable<SDKUserMessage> {
  private values: SDKUserMessage[] = [];
  private waiters: Array<(value: IteratorResult<SDKUserMessage>) => void> = [];
  private ended = false;

  push(value: SDKUserMessage) {
    if (this.ended) throw new Error('Claude input is closed');
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  close() {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value) return Promise.resolve({ value, done: false });
        if (this.ended) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

/** Whether Claude's last rate limit report means requests are refused: rejected, with no overage to fall back on. */
export const claudeLimited = (info?: { status: string; overageStatus?: string }) =>
  info?.status === 'rejected' && info.overageStatus !== 'allowed' && info.overageStatus !== 'allowed_warning';

/** How long a resume waits for Claude to start before it goes on (ClaudeTransport.booted). */
const BOOT_MS = 15_000;

/**
 * A Claude session's main chain, read from its transcript by the Agent SDK: user and assistant entries
 * in order, with their transcript uuids. Found under `dir`'s project, else in any project (a session
 * resumed or forked from another directory). Empty when the session has no transcript yet.
 */
export async function claudeChain(sessionId: string, dir?: string): Promise<Array<{ uuid: string; type: 'user' | 'assistant'; toolResult?: boolean }>> {
  const { getSessionMessages } = await claudeSdk();
  let messages: any[] = dir ? await getSessionMessages(sessionId, { dir }) : [];
  if (!messages.length) messages = await getSessionMessages(sessionId);
  return messages.filter(message => (message.type === 'user' || message.type === 'assistant') && typeof message.uuid === 'string').map(message => {
    const content = message.message?.content;
    const toolResult = message.type === 'user' && Array.isArray(content) && content.length > 0 && content.every((block: any) => block?.type === 'tool_result');
    return { uuid: message.uuid, type: message.type, ...(toolResult ? { toolResult: true } : {}) };
  });
}

/** Maps Claude Agent SDK streaming sessions to the normalized runtime protocol. */
/** A transport's private MCP directory in the temporary directory: `alp-mcp-<pid of its process>-<random>`. */
const MCP_PREFIX = 'alp-mcp-';
const MCP_DIRECTORY = /^alp-mcp-(\d+)-[A-Za-z0-9]{6}$/;

/**
 * Removes the private MCP directories (credentials, t-c212) that transports of processes no longer
 * running left in `directory` (a crash or a kill skips close()), each by its exact path. A directory
 * of a running process, another user's, or a link is left alone. Returns how many it removed.
 */
export function reclaimMcpDirectories(directory = os.tmpdir()): number {
  let removed = 0;
  let names: string[];
  try { names = readdirSync(directory); } catch { return 0; }
  for (const name of names) {
    const pid = Number(MCP_DIRECTORY.exec(name)?.[1]);
    if (!pid || pid === process.pid || alive(pid)) continue;
    const target = path.join(directory, name);
    try {
      const info = lstatSync(target);
      if (!info.isDirectory() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) continue;
      rmSync(target, { recursive: true, force: true });
      removed++;
    } catch {}
  }
  return removed;
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error: any) { return error?.code === 'EPERM'; }
}

export class ClaudeTransport {
  declare private readonly command: string;
  declare private readonly cwd: string;
  declare private readonly env: NodeJS.ProcessEnv;
  constructor(command: string, cwd: string, env: NodeJS.ProcessEnv) {
    this.command = command;
    this.cwd = cwd;
    this.env = env;
    if (!path.isAbsolute(command)) {
      const names = process.platform === 'win32' && !path.extname(command) ? [command, `${command}.exe`] : [command];
      const candidates = (env.PATH ?? '').split(path.delimiter).filter(Boolean).flatMap(directory => names.map(name => path.resolve(directory, name)));
      const executable = candidates.find(candidate => {
        try { accessSync(candidate, constants.X_OK); return statSync(candidate).isFile(); } catch { return false; }
      });
      if (!executable) throw new Error('Claude executable not found on PATH; set ALP_CLAUDE_BIN to an absolute native executable');
      this.command = realpathSync(executable);
    }
    if (/\.(cmd|bat|ps1)$/i.test(this.command)) {
      throw new Error('Claude executable must be a native binary, not a shell launcher');
    }
  }
  private listeners = new Set<Listener>();
  private failures = new Set<(error: Error) => void>();
  private requestHandler?: RequestHandler;
  /** Whether the workspace had a .claude directory before a sandboxed session started. */
  private claudeDirectory?: boolean;
  private input = new InputQueue();
  private query?: ClaudeQuery;
  private pump?: Promise<void>;
  private config?: NativeConfig;
  private threadId = '';
  private activeTurn?: string;
  private closed = false;
  private assistantText = new Map<string, { blocks: Map<number, { text: string; final: boolean }>; seen: Set<string> }>();
  private streamingMessage?: string;
  private toolCalls = new Map<string, { name: string; command: string; input: unknown }>();
  /** The last rate limit Claude reported, and whether the running turn hit one. */
  private rateLimit?: { status: string; resetsAt?: number; overageStatus?: string; rateLimitType?: string; utilization?: number };
  private limitedTurn = false;
  /** The model's context window and the fill at which Claude compacts it, as Claude reports them (ALPD §57). */
  private contextWindow?: number;
  private compactAt?: number;
  /** Whether getContextUsage gave the window; a result's modelUsage then never replaces it. */
  private windowMeasured = false;
  /** The model Claude's init message says this query runs with. */
  private nativeModel?: string;
  /** The compaction running now, from its start to its boundary. */
  private compaction?: string;
  /** The plugin directory that loads the agent's skills, removed on close. */
  private skillDirectory?: string;
  /** The private directory (0700) of the MCP configuration file (0600) Claude reads at start, removed on close (t-c212). */
  private mcpDirectory?: string;
  /** ALP's in-process MCP server of this process, given again with every mcp/set. */
  private sdkServers: Record<string, any> = {};
  /** Whether a turn ran in this process; before one, an error result is a boot refusal. */
  private turnsStarted = false;
  /** Rejects when the process fails, for a resume that waits for Claude to start. */
  private bootFailure?: Promise<never>;
  private rejectBoot?: (error: Error) => void;
  private bootError?: Error;


  async orchestrationContext() {
    const [catalog, usage] = await Promise.all([
      optionalRead(async () => this.query ? this.query.supportedModels() : undefined),
      // Without a session yet, a short-lived Claude process answers (ALPD §58); it takes a second or two.
      this.query
        ? optionalRead(async () => this.query!.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }))
        : optionalRead(() => this.probe(probe => probe.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })), 15_000),
    ]);
    return { runtime: 'claude', observedAt: new Date().toISOString(), catalogAvailable: Array.isArray(catalog),
      models: (catalog ?? []).map(model => ({ id: `claude:${model.value}`, label: model.displayName,
        description: model.description, thinking: model.supportedEffortLevels })), usage: claudeUsage(usage) };
  }
  /**
   * Claude's slash commands, skills included, for the composer (t-f628); none before the session starts.
   * Not the ones whose work ALP does itself (t-efa3): /clear (/reset, /new) moves Claude to a new conversation ALP does not
   * follow, and /compact and /rewind skip ALP's checkpoint and its rewind of the timeline. A command of the user's
   * named new or reset is offered (t-5ac5, customClearAliases); one named clear, compact or rewind never runs, Claude's wins.
   */
  async commands() {
    const listed = await this.listCommands();
    const custom = customClearAliases(listed);
    return (Array.isArray(listed) ? listed : []).filter(command => typeof command?.name === 'string' && command.name
      && (!ALP_HANDLED_COMMANDS.has(command.name) || (command.builtin !== true && custom.has(command.name)))).map(command => ({
      name: command.name, description: typeof command.description === 'string' ? command.description : '',
      ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
      kind: command.name.startsWith(`${SKILL_PLUGIN}:`) ? 'skill' as const : 'command' as const,
    }));
  }
  /** The aliases of /clear that run a command of the user's, as the last listing said (t-5ac5); none before one. */
  customCommands(): ReadonlySet<string> { return this.customAliases; }
  private customAliases: ReadonlySet<string> = new Set();
  private async listCommands() {
    const listed = this.query ? await optionalRead(async () => this.query!.supportedCommands(), 10_000) : undefined;
    if (Array.isArray(listed)) this.customAliases = customClearAliases(listed);
    return listed;
  }
  async initialize() {}

  /** The models Claude offers now, from a Claude process that sends no prompt and is closed after (t-e5ee). */
  async probeModels(signal?: AbortSignal) {
    const { query } = await claudeSdk();
    if (signal?.aborted) throw new Error('aborted');
    const probe = query({ prompt: new InputQueue(), options: { cwd: this.cwd, env: this.env, settingSources: [], persistSession: false, strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: this.command, ...scriptExecutable(this.command) } }) as ClaudeQuery;
    // A probe that outlives its bound is closed, so a hanging Claude process never stays behind.
    const stop = () => probe.close();
    signal?.addEventListener('abort', stop);
    try {
      const models = await probe.supportedModels();
      return models.map(model => ({ id: model.value, label: model.displayName, description: model.description, efforts: model.supportedEffortLevels ?? undefined }));
    } finally {
      signal?.removeEventListener('abort', stop);
      probe.close();
    }
  }

  /**
   * The usage report and the signed-in account's email, for daemon.usage only (owner-only; ALPD §58).
   * The email never enters orchestrationContext, which agents see in their catalog.
   */
  async usageReport(): Promise<{ usage: ReturnType<typeof claudeUsage>; account: { email: string } | null }> {
    const read = async (query: ClaudeQuery, timeout?: number) => {
      const [usage, info] = await Promise.all([
        optionalRead(async () => query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), timeout),
        optionalRead(async () => query.accountInfo(), timeout),
      ]);
      return { usage: claudeUsage(usage), account: claudeAccount(info) };
    };
    if (this.query) return read(this.query);
    return (await optionalRead(() => this.probe(probe => read(probe, 15_000)), 15_000)) ?? { usage: claudeUsage(undefined), account: null };
  }

  /** Reads from a Claude process that sends no prompt and is closed after: the plan's usage before a session starts. */
  private async probe<T>(read: (probe: ClaudeQuery) => Promise<T>): Promise<T | undefined> {
    if (this.closed) return undefined;
    const { query } = await claudeSdk();
    const probe = query({ prompt: new InputQueue(), options: { cwd: this.cwd, env: this.env, settingSources: [], persistSession: false, strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: this.command, ...scriptExecutable(this.command) } }) as ClaudeQuery;
    try {
      return await read(probe);
    } finally {
      probe.close();
    }
  }

  onNotification(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onFailure(listener: (error: Error) => void) {
    this.failures.add(listener);
    return () => this.failures.delete(listener);
  }

  onRequest(handler: RequestHandler) {
    this.requestHandler = handler;
  }

  async request(method: string, params: any): Promise<any> {
    if (this.closed) throw new Error('Runtime is closed');

    if (method === 'session/configure') {
      if (!this.query || !this.config) throw new Error('Claude thread is not initialized');
      await this.query.setPermissionMode(claudePermissionMode(params.sandbox));
      this.config.sandbox = params.sandbox;
      return {};
    }

    // The session's MCP servers change while Claude runs (t-c212: a client gives back those alpd withheld):
    // Claude connects them through its control channel, never its command line; a restart reads the file.
    if (method === 'mcp/set') {
      if (!this.query || !this.config) throw new Error('Claude thread is not initialized');
      this.config.mcpServers = params.mcpServers;
      const external = this.convertMcp(params.mcpServers);
      if (Object.keys(external).length) this.writeMcpConfig(external);
      const result = await this.query.setMcpServers({ ...external, ...this.sdkServers });
      return { added: result?.added ?? [], errors: result?.errors ?? {} };
    }

    if (method === 'thread/chain') return { entries: await claudeChain(params.threadId, params.cwd ?? this.cwd) };

    if (method === 'thread/delete') {
      const { deleteSession } = await claudeSdk();
      await deleteSession(params.threadId, params.cwd ? { dir: params.cwd } : {});
      return {};
    }

    if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
      this.clearAssistantText();
      const { base, requireHistory, ...config } = params as NativeConfig & { base?: { threadId: string; at?: string }; requireHistory?: boolean };
      this.config = config as NativeConfig;
      this.threadId =
        method === 'thread/resume' ? params.threadId : randomUUID();
      // A fork resumes the thread's history under a new id, leaving the thread itself unchanged.
      const from = method === 'thread/start' ? undefined
        : method === 'thread/resume' ? await this.resumeFrom(params.threadId, base, requireHistory)
        : { resume: params.threadId, fork: true };
      await this.start(from);
      // A resume Claude refuses at boot (a missing session, a cut it cannot make) fails this request, not a later turn.
      if (method === 'thread/resume' && (base || requireHistory)) await this.booted();
      return {
        thread: { id: this.threadId, turns: [] },
        cwd: this.cwd,
        model: params.model,
        reasoningEffort: params.thinking,
      };
    }

    if (method === 'turn/start' || method === 'turn/steer') {
      if (!this.query) throw new Error('Claude thread is not initialized');
      const turnId = method === 'turn/steer'
        ? params.expectedTurnId
        : randomUUID();
      if (method === 'turn/start') {
        this.clearAssistantText();
        this.activeTurn = turnId;
        this.turnsStarted = true;
      }
      this.input.push({
        type: 'user',
        message: {
          role: 'user',
          content: params.input.map(claudeContent),
        },
        parent_tool_use_id: null,
        // A turn's prompt entry in the transcript carries the turn's id, so ALP can cut the conversation at it (§12.7).
        uuid: method === 'turn/start' ? turnId : randomUUID(),
        session_id: this.threadId,
      });
      return method === 'turn/start' ? { turn: { id: turnId } } : {};
    }

    // t-0e56: Claude compacts on its /compact command, a turn of its own with what the summary must keep.
    if (method === 'thread/compact/start') {
      if (!this.query) throw new Error('Claude thread is not initialized');
      if (this.activeTurn) throw new Error('A turn is running');
      const turnId = randomUUID();
      this.clearAssistantText();
      this.activeTurn = turnId;
      this.turnsStarted = true;
      this.emit('turn/started', { threadId: this.threadId, turn: { id: turnId } });
      const instructions = typeof params.instructions === 'string' ? ` ${params.instructions.trim()}` : '';
      this.input.push({ type: 'user', message: { role: 'user', content: `/compact${instructions}` }, parent_tool_use_id: null, uuid: turnId, session_id: this.threadId });
      return {};
    }

    if (method === 'turn/interrupt') {
      this.streamingMessage = undefined;
      await this.query?.interrupt();
      return {};
    }

    throw new Error(`Unsupported Claude runtime operation '${method}'`);
  }

  /**
   * How a resume starts. With a base, a session whose transcript does not exist yet is made from the
   * base's conversation cut at `at` (a fork or rewind, §12.7): Claude writes it, under this session's
   * id, only when its first prompt runs. Otherwise, the session's own transcript.
   */
  private async resumeFrom(threadId: string, base?: { threadId: string; at?: string }, requireHistory?: boolean) {
    const own = base || requireHistory ? await claudeChain(threadId, this.config!.cwd) : [];
    if (!base || own.length) {
      if (requireHistory && !own.length) throw new Error(`Claude session ${threadId} not found`);
      return { resume: threadId, fork: false };
    }
    const source = await claudeChain(base.threadId, this.config!.cwd);
    if (!source.length) throw new Error(`Claude session ${base.threadId} not found`);
    if (base.at && !source.some(entry => entry.uuid === base.at)) throw new Error(`Claude session ${base.threadId} has no entry ${base.at}`);
    return { resume: base.threadId, fork: true, at: base.at };
  }

  /**
   * Waits until Claude has started: its answer to the SDK's initialize request, or the failure that
   * ends it first. Past BOOT_MS ALP goes on, as any resume does, and a later refusal fails the session.
   */
  private async booted() {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.query!.initializationResult?.().then(() => undefined, () => undefined),
        this.bootFailure,
        new Promise<void>(resolve => { timer = setTimeout(resolve, BOOT_MS); }),
      ]);
    } finally { clearTimeout(timer); }
    // A refusal can arrive with the answer itself; let the stream deliver it.
    await new Promise(resolve => setImmediate(resolve));
    if (this.bootError) throw this.bootError;
  }

  private async start(from?: { resume: string; fork: boolean; at?: string }) {
    const { createSdkMcpServer, query, tool } = await claudeSdk();
    const config = this.config!;
    // Process MCP servers reach Claude in a private file, never on its command line, where any
    // local process could read their headers and env (t-c212). Only ALP's in-process server stays an option.
    const external = this.convertMcp(config.mcpServers);
    const mcpConfig = Object.keys(external).length ? this.writeMcpConfig(external) : undefined;
    const mcpServers: Record<string, any> = {};

    if (config.dynamicTools.length) {
      const tools = config.dynamicTools.map(definition => {
        const base = toolShapes[definition.name];
        if (!base) throw new Error(`Unsupported ALP tool '${definition.name}'`);
        // A role's definition may offer fewer actions (alp_task) and fewer fields than the full shape.
        const schema = (definition as { inputSchema?: { properties?: Record<string, { enum?: string[] }> } }).inputSchema?.properties;
        const actions = schema?.action?.enum;
        const shape = Object.fromEntries(Object.entries(base)
          .filter(([key]) => !schema || key in schema)
          .map(([key, value]) => [key, key === 'action' && actions?.length ? z.enum(actions as [string, ...string[]]) : value]));
        return tool(definition.name, definition.description, shape, async (args: Record<string, unknown>) => {
          if (!this.requestHandler || !this.activeTurn) {
            return {
              content: [{ type: 'text', text: 'ALP tools are unavailable' }],
              isError: true,
            };
          }
          const callId = `claude-tool-${randomUUID()}`;
          this.emit('item/started', {
            threadId: this.threadId,
            item: {
              type: 'dynamicToolCall',
              id: callId,
              callId,
              tool: definition.name,
              arguments: args,
              status: 'inProgress',
            },
          });
          const result: any = await this.requestHandler('item/tool/call', {
            threadId: this.threadId,
            turnId: this.activeTurn,
            callId,
            namespace: null,
            tool: definition.name,
            arguments: args,
          });
          this.emit('item/completed', {
            threadId: this.threadId,
            item: {
              type: 'dynamicToolCall',
              id: callId,
              callId,
              tool: definition.name,
              arguments: args,
              status: result?.success === false ? 'failed' : 'completed',
              success: result?.success !== false,
              contentItems: result?.contentItems ?? [],
            },
          });
          return {
            content: (result?.contentItems ?? []).map((item: any) => ({
              type: 'text' as const,
              text: item.text ?? JSON.stringify(item),
            })),
            isError: result?.success === false,
          };
        });
      });
      mcpServers.alp = createSdkMcpServer({
        name: 'alp',
        version: '0.0.0',
        tools,
      });
    }

    if (config.floor) this.claudeDirectory ??= existsSync(path.join(config.cwd, '.claude'));
    const rules = config.permissions || config.floor ? { allow: [], deny: [], ...config.permissions, ...(config.floor ? { floor: config.floor, floorRoot: config.cwd } : {}) } : null;
    const { settings: ruleSettings, ...permissions } = claudePermissions(config.sandbox, () => config.sandbox, rules,
      async request => (this.requestHandler ? await this.requestHandler('item/permission/request', request) as PermissionAnswer : { allow: false, message: 'No one can approve it' }));
    const settings = { ...(config.thinking === 'ultracode' ? { ultracode: true } : {}), ...(config.context ? { autoCompactWindow: config.context } : {}), ...ruleSettings };
    // The agent's skills as Claude Code's own, so Claude lists them with their descriptions and calls them with Skill.
    const plugins: Array<{ type: 'local'; path: string; skipMcpDiscovery: boolean }> = [];
    if (config.skills?.length) {
      try {
        this.skillDirectory ??= path.join(os.tmpdir(), 'alp-skills', randomUUID());
        plugins.push({ type: 'local', path: skillPlugin(this.skillDirectory, config.skills), skipMcpDiscovery: true });
      } catch {
        // The skills stay listed in the instructions by file.
      }
    }
    this.sdkServers = mcpServers;
    const options = {
      cwd: config.cwd,
      env: this.env,
      model: config.model,
      effort: ['none', 'off', 'ultracode'].includes(config.thinking) ? undefined : config.thinking,
      thinking: ['none', 'off'].includes(config.thinking) ? { type: 'disabled' } : { type: 'adaptive' },
      systemPrompt: config.developerInstructions,
      ...permissions,
      ...(Object.keys(settings).length ? { settings } : {}),
      mcpServers,
      ...(mcpConfig ? { extraArgs: { 'mcp-config': mcpConfig } } : {}),
      strictMcpConfig: true,
      settingSources: [],
      ...(plugins.length ? { plugins } : {}),
      persistSession: !config.ephemeral,
      promptSuggestions: false,
      includePartialMessages: true,
      ...(from ? { resume: from.resume, ...(from.fork ? { forkSession: true, sessionId: this.threadId } : {}), ...(from.at ? { resumeSessionAt: from.at } : {}) } : { sessionId: this.threadId }),
      // Explicit native path avoids SDK optional binaries inside Electron app.asar.
      pathToClaudeCodeExecutable: this.command,
      ...scriptExecutable(this.command),
    };

    this.bootFailure = new Promise<never>((_, reject) => { this.rejectBoot = reject; });
    this.bootFailure.catch(() => {});
    this.query = query({ prompt: this.input, options }) as ClaudeQuery;
    this.pump = this.consume(this.query).catch((error) => this.fail(error));
    void this.measureContext();
    // The listing says which of /new and /reset are the user's own, before the first prompt is checked.
    void this.listCommands();
  }

  /** Reads the window and the compaction threshold Claude resolved for this session, before any turn. */
  private async measureContext() {
    // The first read waits for Claude to start; a reply from usage lets ALP guess meanwhile.
    const usage: any = await optionalRead(async () => this.query?.getContextUsage({ detail: 'summary' }), 60_000);
    if (!usage) return;
    const window = usage.rawMaxTokens ?? usage.maxTokens;
    if (typeof window === 'number' && window > 0) {
      this.contextWindow = window;
      this.windowMeasured = true;
    }
    this.compactAt = usage.isAutoCompactEnabled !== false && typeof usage.autoCompactThreshold === 'number' && usage.autoCompactThreshold > 0 ? usage.autoCompactThreshold : undefined;
  }

  /** Writes `servers` as Claude's --mcp-config file in this transport's private directory; a restart rewrites it. */
  private writeMcpConfig(servers: Record<string, any>) {
    this.mcpDirectory ??= mkdtempSync(path.join(os.tmpdir(), `${MCP_PREFIX}${process.pid}-`));
    const file = path.join(this.mcpDirectory, 'mcp.json');
    writeFileSync(file, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
    return file;
  }

  private convertMcp(values: Record<string, any>) {
    const result: Record<string, any> = {};
    for (const [name, value] of Object.entries(values)) {
      result[name] = value.url
        ? {
            type: 'http',
            url: value.url,
            headers: value.http_headers ?? {},
          }
        : {
            type: 'stdio',
            command: value.command,
            args: value.args ?? [],
            env: value.env ?? {},
          };
    }
    return result;
  }

  private async consume(stream: ClaudeQuery) {
    for await (const message of stream) this.handle(message);
    if (!this.closed) this.fail(new Error('Claude session exited'));
  }

  private handle(message: SDKMessage) {
    if (this.closed) return;
    if (message.type === 'rate_limit_event') {
      this.rateLimit = message.rate_limit_info;
      this.emit('account/rateLimits/updated', { claude: message.rate_limit_info });
      return;
    }
    // Claude starts a turn by itself when a background task it ran ends (ALPD §56). Adopt it, so
    // ALP's tools work in it and its end is reported like any other turn's.
    const streamStart = message.type === 'stream_event' && message.event?.type === 'message_start';
    if ((message.type === 'assistant' || streamStart) && !message.parent_tool_use_id && !this.activeTurn) {
      this.activeTurn = randomUUID();
      this.emit('turn/started', { threadId: this.threadId, turn: { id: this.activeTurn } });
    }
    if (message.type === 'stream_event') {
      if (message.parent_tool_use_id) return;
      const event = message.event;
      if (event.type === 'message_start') {
        this.streamingMessage = event.message.id;
      } else if (event.type === 'message_stop') {
        this.streamingMessage = undefined;
      } else if (this.streamingMessage) {
        const id = this.streamingMessage;
        const state = this.assistantState(id);
        let delta: string | undefined;
        if (event.type === 'content_block_start' && event.content_block.type === 'text') {
          state.blocks.set(event.index, { text: event.content_block.text, final: false });
          delta = event.content_block.text;
        } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          const block = state.blocks.get(event.index);
          if (block && !block.final) {
            block.text += event.delta.text;
            delta = event.delta.text;
          }
        }
        if (delta) this.emit('item/agentMessage/delta', { threadId: this.threadId, turnId: this.activeTurn, itemId: id, delta });
      }
      return;
    }
    if (message.type === 'assistant' && message.error === 'rate_limit') this.limitedTurn = true;
    // The model Claude Code says it runs this query with (its init message), so ALP can show it took a configured one (§12.9).
    if (message.type === 'system' && message.subtype === 'init' && typeof (message as any).model === 'string') {
      this.nativeModel = (message as any).model;
      this.emit('alp/nativeModel', { threadId: this.threadId, model: (message as any).model });
    }
    // A compaction, reported as Codex reports one: a contextCompaction item from start to end (ALPD §57).
    if (message.type === 'system' && (message.subtype === 'status' || message.subtype === 'compact_boundary')) {
      const system = message as any;
      if (system.subtype === 'status' && system.status === 'compacting' && !this.compaction) {
        this.compaction = randomUUID();
        this.emit('item/started', { threadId: this.threadId, turnId: this.activeTurn, item: { type: 'contextCompaction', id: this.compaction } });
      } else if (system.subtype === 'status' && system.compact_result === 'failed') {
        this.emit('item/completed', { threadId: this.threadId, turnId: this.activeTurn, item: { type: 'contextCompaction', id: this.compaction ?? randomUUID(), status: 'failed', error: system.compact_error } });
        this.compaction = undefined;
      } else if (system.subtype === 'compact_boundary') {
        const meta = system.compact_metadata ?? {};
        this.emit('item/completed', {
          threadId: this.threadId, turnId: this.activeTurn,
          item: { type: 'contextCompaction', id: this.compaction ?? randomUUID(), status: 'completed', trigger: meta.trigger, preTokens: meta.pre_tokens, postTokens: meta.post_tokens },
        });
        this.compaction = undefined;
      }
      return;
    }
    // How full the context is, reported as Codex does: the tokens of the latest model call against the window.
    // Until Claude has said what its window is, ALP does not guess one (ALPD §57).
    const usage = message.type === 'assistant' && !message.parent_tool_use_id ? (message.message as any).usage : undefined;
    if (usage) {
      // A count Claude did not send stays absent, never a 0 (t-55bb.1): the total is left out when no count came.
      const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
      const inputTokens = count(usage.input_tokens), cachedInputTokens = count(usage.cache_read_input_tokens);
      const creationTokens = count(usage.cache_creation_input_tokens), outputTokens = count(usage.output_tokens);
      // What the context holds needs the input and the output; a cache count the API left out is no cache use.
      const context = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + (cachedInputTokens ?? 0) + (creationTokens ?? 0) + outputTokens : undefined;
      const last = {
        ...(context !== undefined ? { totalTokens: context } : {}),
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      };
      if (Object.keys(last).length) this.emit('thread/tokenUsage/updated', {
        threadId: this.threadId, turnId: this.activeTurn,
        tokenUsage: { last, total: last, modelContextWindow: this.contextWindow ?? null, ...(this.compactAt ? { autoCompactTokens: this.compactAt } : {}) },
      });
    }
    if (message.type === 'result') {
      // The session's cost so far, as Claude counts it; a viewer shows it with the context meter.
      const cost = (message as any).total_cost_usd;
      // Only when it was not measured: the measured window may be the setting's, smaller than the model's.
      // modelUsage lists every model the query called, subagents' too: only the session model's entry is its window.
      const window = this.windowMeasured ? undefined : sessionModelWindow((message as any).modelUsage, [this.nativeModel, this.config?.model]);
      if (window) this.contextWindow = window;
      // The window goes with the cost, before the turn ends: the first turn's turn.usage can then say how full the context is (t-55bb.1).
      const tokenUsage = {
        ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { totalCostUsd: cost } : {}),
        ...(this.contextWindow ? { modelContextWindow: this.contextWindow } : {}),
      };
      if (Object.keys(tokenUsage).length) this.emit('thread/tokenUsage/updated', { threadId: this.threadId, turnId: this.activeTurn, tokenUsage });
    }
    if (message.type === 'assistant' && !message.parent_tool_use_id) {
      const id = message.message.id;
      const state = this.assistantState(id);
      if (message.uuid && state.seen.has(message.uuid)) return;
      if (message.uuid) state.seen.add(message.uuid);
      for (const block of message.message.content as any[]) {
        if (block.type === 'text') {
          // SDK 0.3.292 delivers one authoritative assistant event per completed
          // block, sharing message.id. Replace that block's draft, never append
          // the final text to its streamed draft or replace earlier final blocks.
          const pending = [...state.blocks.entries()].sort(([a], [b]) => a - b).find(([, value]) => !value.final);
          const index = pending?.[0] ?? Math.max(-1, ...state.blocks.keys()) + 1;
          state.blocks.set(index, { text: block.text, final: true });
          this.emit('item/completed', {
            threadId: this.threadId,
            item: { type: 'agentMessage', id, text: [...state.blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block.text).join('') },
          });
        } else if (block.type === 'tool_use') {
          const command = block.name === 'Bash'
            ? String(block.input?.command ?? '')
            : `${block.name} ${JSON.stringify(block.input ?? {})}`;
          this.toolCalls.set(block.id, { name: block.name, command, input: block.input });
          // The command stays what skill use, copy escapes and the journal read; the typed detail rides along.
          const detail = claudeToolDetail(block.name, block.input);
          this.emit('item/started', {
            threadId: this.threadId,
            item: {
              type: 'commandExecution',
              id: block.id,
              command,
              cwd: this.cwd,
              status: 'inProgress',
              aggregatedOutput: '',
              ...(detail ? { tool: block.name, detail } : {}),
            },
          });
        }
      }
      return;
    }

    if (message.type === 'user') {
      const content = Array.isArray(message.message.content)
        ? message.message.content as any[]
        : [];
      // The SDK's structured output belongs to the message's one tool result.
      const results = content.filter(block => block.type === 'tool_result');
      const structured = results.length === 1 ? (message as any).tool_use_result : undefined;
      for (const block of results) {
        const call = this.toolCalls.get(block.tool_use_id);
        if (!call) continue;
        const output = typeof block.content === 'string'
          ? block.content
          : JSON.stringify(block.content ?? '');
        const text = resultText(block.content);
        const detail = claudeToolDetail(call.name, call.input, { text, structured, error: Boolean(block.is_error) });
        this.emit('item/completed', {
          threadId: this.threadId,
          item: {
            type: 'commandExecution',
            id: block.tool_use_id,
            command: call.command,
            cwd: this.cwd,
            status: block.is_error ? 'failed' : 'completed',
            exitCode: block.is_error ? 1 : 0,
            aggregatedOutput: output,
            ...(detail ? { tool: call.name, detail, ...(block.is_error ? { error: text } : {}) } : {}),
          },
        });
        this.toolCalls.delete(block.tool_use_id);
      }
      return;
    }

    // Before any turn, an error result is Claude refusing to start the session (a resume it rejected).
    // The SDK then ends the stream with this error, which fails the transport as before.
    if (message.type === 'result' && message.is_error && !this.activeTurn && !this.turnsStarted) {
      this.refuseBoot(new Error(message.errors?.length ? message.errors.join('; ') : 'Claude refused to start the session'));
      return;
    }
    if (message.type === 'result') this.clearAssistantText();
    if (message.type === 'result' && this.activeTurn) {
      const turnId = this.activeTurn;
      this.activeTurn = undefined;
      // A usage limit ends the turn with an error message or a failed result; report it as Codex does.
      const limited = this.limitedTurn || (message.is_error && claudeLimited(this.rateLimit));
      this.limitedTurn = false;
      const failed = message.is_error || limited;
      this.emit('turn/completed', {
        threadId: this.threadId,
        turn: {
          id: turnId,
          status: failed ? 'failed' : 'completed',
          ...(failed
            ? { error: {
              message: limited ? `Claude usage limit reached${this.rateLimit?.resetsAt ? `; resets ${new Date(this.rateLimit.resetsAt * 1000).toISOString()}` : ''}` : 'errors' in message && message.errors?.length ? message.errors.join('; ') : 'Claude turn failed',
              ...(limited ? { codexErrorInfo: 'usageLimitExceeded', ...(this.rateLimit?.resetsAt ? { resetsAt: this.rateLimit.resetsAt } : {}) } : {}),
            } }
            : {}),
        },
      });
    }
  }

  private refuseBoot(error: Error) {
    this.bootError ??= error;
    this.rejectBoot?.(error);
  }

  private emit(method: string, params: any) {
    for (const listener of this.listeners) listener(method, params);
  }

  private assistantState(id: string) {
    let state = this.assistantText.get(id);
    if (!state) this.assistantText.set(id, state = { blocks: new Map(), seen: new Set() });
    return state;
  }

  private clearAssistantText() {
    this.streamingMessage = undefined;
    this.assistantText.clear();
  }

  private fail(value: unknown) {
    if (this.closed) return;
    this.clearAssistantText();
    const error = value instanceof Error ? value : new Error(String(value));
    this.refuseBoot(error);
    for (const listener of this.failures) listener(error);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.clearAssistantText();
    this.input.close();
    this.query?.close();
    await this.pump?.catch(() => {});
    this.listeners.clear();
    this.failures.clear();
    if (this.skillDirectory) rmSync(this.skillDirectory, { recursive: true, force: true });
    if (this.mcpDirectory) rmSync(this.mcpDirectory, { recursive: true, force: true });
    // Claude's sandbox leaves an empty .claude/.cc-writes in the workspace; remove what it created.
    if (this.claudeDirectory === false && this.config) {
      for (const directory of ['.claude/.cc-writes', '.claude']) { try { rmdirSync(path.join(this.config.cwd, directory)); } catch {} }
    }
  }
}
