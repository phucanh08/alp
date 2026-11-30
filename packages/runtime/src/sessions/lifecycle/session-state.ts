import type { NativeBase, RuntimeTransport } from '../../contracts.ts';
import type { RuntimeKind, SessionSpec, ResolvedSession } from '../../providers/resolve.ts';
import type { MailEvent } from '../../assignments/mailbox.ts';
import type { Worktree, WorktreeChange, Copy } from '../../assignments/isolation/workspace.ts';
import type { Verification } from '@anhlp/alp-core/verify';
import type { Handoff } from '../../assignments/completion/handoff.ts';
import type { SessionUsage } from '../../events.ts';

/** The pause that stopped a turn; a matching resume may arrive before its interruption settles. */
export type ParkPause = { scope: RuntimeKind | 'all'; resumed?: boolean; /** The pause was alpd's, for a full disk (t-2831). */ disk?: boolean };
export type Parked = { reason: string; since: number; prompt?: string; pause?: ParkPause };

export type Session = {
  runtimeKind: RuntimeKind;
  runtime: RuntimeTransport;
  mapping: ResolvedSession;
  threadId: string;
  /** Claude: the conversation threadId is made from on its first prompt, until then (a fork or rewind, §12.7). */
  base?: NativeBase;
  active?: string;
  /** A continued turn accepts a simultaneous user auto prompt as steering. */
  resumedTurn?: string;

  pending: boolean;
  buffered: Array<[string, any]>;
  closed: boolean;

  seen: Set<string>;
  text: Map<string, string>;

  spec: SessionSpec;
  delegation: boolean;
  graph: Record<string, string[]>;
  ancestry: string[];

  parent?: string;
  toolCallId?: string;
  children: Set<string>;

  peerCount: number;
  /** Live assignments this session requested, keyed by child session id. */
  assignments: Map<string, Assignment>;
  /** Root-tree implementation starts since the last new root user turn. */
  calls: number;
  /** Separate finite budget for mandatory read-only reviewer/oracle starts. */
  advisorCalls: number;
  /** A root: accepted user prompts so far; alp_strategy allows one change per value. */
  userTurns?: number;
  /** Main's or lead's strategy (alp_strategy) and the root user turn it changed in; absent means smart. */
  strategy?: { name: 'rush' | 'smart' | 'deep' | 'large'; reason: string; at: string; turn: number };

  mail: MailEvent[];
  waiters: Waiter[];
  lastActivity: number;
  /** Auto-wakes since the last user prompt or new result/question; check-ins do not count. */
  wakes: number;
  /** Failed wake starts since fresh result/question/check-in mail or a user prompt. */
  wakeFailures: number;
  /** When it last got a check-in, or when its assignments started running. */
  checkInAt?: number;
  /** Set by interrupt: pending mail waits for the next user prompt. */
  wakeBlocked: boolean;
  /** An assignment a usage limit or a pause stopped: it waits, open, until its runtime resumes. prompt is what continues it. */
  parked?: Parked;
  /** What the requester of a session parked by its turn's end is told happens next, instead of waiting for alp resume. */
  parkThen?: string;
  /** When ALP restarted this session's native process, within the last RESTART_WINDOW_MS. */
  restarts?: number[];
  /** The last completed native item: progress that keeps the restart breaker closed. */
  progressAt?: number;
  /** A digest of the instructions the session runs with. */
  instructionsSha?: string;
  /** The latest usage its runtime reported, shown in viewers' context meters (ALPD §57). */
  usage?: SessionUsage;
  /** The context advisory was given since the context last emptied (ALPD §57). */
  contextLevel?: number;
  /** How full its context last was, 0..1 (t-0e56). */
  contextFill?: number;
  /** The user asked to compact it; done at the next turn boundary (t-0e56). */
  compactRequested?: boolean;
  /** A compaction in progress (t-0e56): main writing its checkpoint, then the runtime compacting. */
  compacting?: { phase: 'checkpoint' | 'native' | 'fresh'; trigger: 'auto' | 'manual'; checkpoint?: string; startedAt: number; /** Its checkpoint turn was started. */ turn?: boolean; /** The runtime took the native request. */ requested?: boolean };
  /** Compacted since main's last turn began: usage reported meanwhile may still count the old context. */
  compactCooling?: boolean;
  /** A task boundary in its tree since the last idle boundary (t-55bb.8): main closed a task, or one went to review. */
  compactSuggest?: { task: string; status: 'closed' | 'review' };
  /** ALP suggested compacting since the context last emptied (t-55bb.8): not again until a compaction. */
  compactSuggested?: boolean;
  /** When its last compaction failed: automatic ones wait COMPACT_RETRY_MS after it. */
  compactFailedAt?: number;
  /** The user's prompts held while it compacts, sent after (t-0e56). */
  compactBuffer?: import('../../contracts.ts').PromptInput[];
  /** The user's last message to it, seeded into a fresh conversation after a compaction (t-0e56). */
  lastUserText?: string;
  /** An assignment's brief as its requester gave it, repeated after a compaction. */
  brief?: string;
  /** The steers and answers it received after the brief, repeated with it after a compaction (t-55bb.3). */
  received?: import('./received.ts').Received[];
  /** The skills it has used, each logged once (ALPD §59). */
  skillsUsed?: Set<string>;
  /** Skill files beyond SKILL.md the session has read or run, as `<read|run>:<skill>/<relative path>` (skill-resource events). */
  skillResourcesUsed?: Set<string>;
  /** Why the running turn is being stopped, so its end parks the assignment instead of ending it. */
  parkReason?: string;
  parkPause?: ParkPause;
  /** Mail arrived while its runtime was paused; it is delivered on resume. */
  wakeHeld?: boolean;
  /** How many lifecycle operations (a rewind) hold its wakes now; mail waits until the last releases (AlpRuntime.hold). */
  lifecycleHolds?: number;
  /** Its parked work was to continue during a lifecycle hold; it continues when the last hold releases. */
  resumeHeld?: Parked;
  /** An assignment opened but not yet sent its brief: mail waits and rides with the brief's turn. */
  awaitingBrief?: boolean;
  /** Permission questions to the user, one at a time. */
  permissionQueue?: Promise<unknown>;

  toolCalls: Map<string, Promise<unknown>>;
  acknowledged: Promise<void>;

  /** Finished isolated assignments whose change waits for alp_merge or alp_discard. */
  /** Finished worktree assignments waiting for alp_merge or alp_discard; verification holds a failed check. */
  worktrees: Map<string, { agent: string; worktree: Worktree; change: WorktreeChange; taskId?: string; verification?: Verification }>;

  settle?: (state: string, error?: unknown) => void;

  /** This session is the supervisor of its parent, not an assignment. */
  role?: 'supervisor';
  /** A root's supervisor session. */
  supervisor?: string;
  /** What happened in the tree during this root's turn, for its supervisor. */
  journal: string[];
  /** A root: when the user wrote and has had no reply yet. */
  userWaiting?: number;
  /** The turn answers only the supervisor's questions; it is not reviewed again. */
  supervisorWake?: boolean;
  /** The user stopped the current turn: there is nothing of main's to review. */
  userStopped?: boolean;
  /** A digest waits for the supervisor: queued, or behind its current review. */
  reviewPending?: boolean;
  /** A review start is queued behind client operations. */
  reviewQueued?: boolean;
  /** Tasks this root's tree created or worked on, in order, for its todo list. */
  tasks: string[];
  /** The todo list last shown, to show it again only when it changed. */
  tasksShown?: string;

  /** Requesting agent for a child assignment; enables alp_handoff and alp_ask. */
  parentAgent?: string;
  /** The user wrote to this assignment, so it may ask the user too. */
  userOpened?: boolean;
  handoff?: Handoff;
};

export type Assignment = {
  id: string;
  agent: string;
  mode: string;
  /** shared: the requester's checkout; worktree: its own git worktree. */
  isolation: 'shared' | 'worktree';
  worktree?: Worktree;
  /** A disposable copy of the requester's tree the assignment works in; removed when it ends. */
  copy?: Copy;
  /** Commands it ran in the requester's tree instead of its copy. */
  escapes?: string[];
  /** The checkout this assignment holds the write lease of. */
  lease?: string;
  /** Repository/check-out this writer changes, including when an ancestor holds its lease. */
  writeCheckout?: string;
  /** The task this assignment took with alp_delegate { taskId }. */
  taskId?: string;
  /** That task's paths when it started: a parallel lead is checked against them without yielding. */
  taskPaths?: string[];
  /** For a writer in the shared checkout: checkoutFingerprint when it started, to tell whether it changed anything. */
  fingerprint?: string;
  startedAt: number;
  warned: boolean;
  finished: boolean;
  rootId: string;
  /** When the requester expected it done (alp_delegate etaMinutes); a check-in reports passing it, once. */
  eta?: number;
  overdue?: boolean;
  /** The last note it sent its requester, for check-ins. */
  lastNote?: string;
  ask?: { id: string; resolve: (result: unknown) => void };
};

/** 'user': the user wrote to the waiting session, which answers before it waits again. */
export type Waiter = {
  accept: (event: MailEvent) => boolean;
  resolve: (events: MailEvent[] | null | 'user') => void;
  timer?: NodeJS.Timeout;
};
