/**
 * Text the CLI prints for sessions and run logs, kept apart from the commands so
 * golden tests can render fixtures without an alpd (ALPD §39).
 */

/** A session as `alp ps` shows it: the fields of a session snapshot this file reads. */
export type PsSession = {
  id: string, parentId?: string | null, agent: string, runtime: string, model: string, mode: string,
  status: string, parked?: string, activeTurnId?: string | null, busy?: boolean, lastError?: { code?: string } | null,
  projectRoot?: string, title?: string,
};
/** One run-log line: `ts` and `event`, then the fields of that event. */
// any: run-log entries are a union of some thirty event shapes that alp-core does not type yet
export type LogEntry = { ts: string, event: string, [field: string]: any };

/** An instructions part's digest: the part itself in older logs, its `sha` since t-55bb.1. */
const partSha = (part: unknown): unknown => part && typeof part === 'object' ? (part as { sha?: unknown }).sha : part;

const TASK_PAST:Record<string, string> = { create: 'created', update: 'updated', link: 'linked', start: 'started', close: 'closed', reopen: 'reopened', delegate: 'delegated', submit: 'submitted', release: 'released', gate: 'gated', clear: 'cleared a gate of', orphaned: 'reopened (its assignment ended with alpd)' };

/** How long ago `since` was, as 42s, 3m05s or 2h10m. */
export const ago = (since: string, now: number = Date.now()): string => {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s` : `${Math.floor(seconds / 3600)}h${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}m`;
};
/** A duration in the same form. */
export const duration = (ms: number): string => ago(new Date(0).toISOString(), ms);
/** A token count as people say it: 164k, 1M. */
const tokens = (count: unknown): string => typeof count !== 'number' ? '?' : count >= 1_000_000 && count % 1_000_000 < 50_000 ? `${Math.round(count / 1_000_000)}M` : `${Math.round(count / 1000)}k`;

/** `alp ps`: sessions as a tree, one line each. */
export function renderPs(sessions: PsSession[]): string[] {
  const lines: string[] = [];
  const children = new Map<string, PsSession[]>();
  for (const session of sessions) {
    const key = session.parentId ?? '';
    children.set(key, [...(children.get(key) ?? []), session]);
  }
  const print = (session: PsSession, depth: number) => {
    const status = session.parked ? `parked (${session.parked})` : session.status === 'running' || session.status === 'idle' ? (session.activeTurnId ? 'running' : session.busy ? 'waiting' : 'idle') : session.lastError?.code ?? session.status;
    lines.push(`${'  '.repeat(depth)}${session.id}  ${session.agent}  ${session.runtime}:${session.model}  ${session.mode}  ${status}${depth ? '' : `  ${session.projectRoot}${session.title ? `  "${session.title}"` : ''}`}`);
    for (const child of children.get(session.id) ?? []) print(child, depth + 1);
  };
  for (const root of children.get('') ?? []) print(root, 0);
  return lines;
}

/** `alp log`: one line per run-log entry, with its time. */
export function renderLog(rootId: string, entries: LogEntry[]): string[] {
  const lines: string[] = [];
  const agents = new Map<string, string>();
  for (const entry of entries) {
    const time = entry.ts.slice(11, 19);
    let text: string;
    switch (entry.event) {
      case 'assignment.started':
        agents.set(entry.assignmentId, entry.agent);
        text = `${entry.parentAgent} → ${entry.agent} (${entry.mode}${entry.isolation === 'worktree' ? ', worktree' : ''}, ${entry.model}${entry.wait === false ? ', async' : ''}): ${entry.task.split('\n')[0].slice(0, 120)}`;
        break;
      case 'assignment.finished':
        text = `${entry.agent} ${entry.status} after ${duration(entry.durationMs ?? 0)}${entry.handoff ? `, handoff ${entry.handoff.outcome}${entry.handoff.verdict ? `, verdict ${entry.handoff.verdict.result.toUpperCase()}` : ''}: ${entry.handoff.summary.split('\n')[0].slice(0, 120)}` : ''}${entry.error ? `: ${entry.error}` : ''}${entry.reconciled ? ' (after a restart)' : ''}`;
        break;
      case 'mail':
        // Board pins are logged once, as board.pin, not per reader.
        if (entry.kind === 'board') continue;
        text = `✉ ${entry.kind} ${entry.from} → ${entry.to === rootId ? 'main' : agents.get(entry.to) ?? entry.to}${entry.body ? `: ${entry.body.split('\n')[0].slice(0, 120)}` : ''}`;
        break;
      case 'board.pin':
        text = `${entry.kind === 'claim' ? '⚑' : entry.kind === 'decision' ? '◆' : '•'} ${entry.agent} pins ${entry.kind} ${entry.pinId}${entry.task ? ` for ${entry.task}` : ''}${entry.paths ? ` [${entry.paths.join(', ')}]` : ''}: ${entry.body.split('\n')[0].slice(0, 120)}`;
        break;
      case 'task':
        text = `☐ ${entry.agent} ${TASK_PAST[entry.action] ?? entry.action} ${entry.id} "${entry.title}" → ${entry.status}${entry.detail ? `: ${entry.detail.split('\n')[0].slice(0, 120)}` : ''}`;
        break;
      case 'strategy':
        text = `◇ ${entry.agent} strategy ${entry.previous ?? 'smart'} → ${entry.strategy}: ${String(entry.reason ?? '').split('\n')[0].slice(0, 120)}`;
        break;
      case 'board.unpin':
        text = `⚐ ${entry.pinId} by ${entry.agent} ${entry.reason === 'session_ended' ? 'released when its session ended' : 'taken down'}`;
        break;
      case 'human.question':
        text = `? ${entry.agent} asks the user [${entry.questionId}]: ${entry.body.split('\n')[0].slice(0, 120)}`;
        break;
      case 'verify':
        text = `${entry.skipped ? '–' : entry.passed ? '✓' : '✗'} verify in the ${entry.where}${entry.taskId ? ` for ${entry.taskId}` : ''}${entry.assignmentId ? ` (${entry.assignmentId})` : ''}: ${entry.skipped ? `skipped: ${entry.skipped}` : entry.detail}`;
        break;
      case 'epic.landed':
        text = `◆ ${entry.agent} closed ${entry.id} "${entry.title}": ${entry.tasks} tasks, ${entry.reworked} reworked`;
        break;
      case 'notice':
        text = `${entry.level === 'error' ? '‼' : entry.level === 'warning' ? '!' : 'ℹ'} ${entry.text}`;
        break;
      case 'assignment.parked':
        text = `⏸ ${entry.agent} ${entry.assignmentId} parked: ${entry.reason}`;
        break;
      case 'assignment.resumed':
        text = `▶ ${entry.agent} ${entry.assignmentId} resumed`;
        break;
      case 'instructions':
        // Since t-55bb.1 each part is { sha?, chars }; before, the digest itself.
        text = `# ${entry.agent} instructions ${entry.sha} (ALP.md ${partSha(entry.parts?.project)}, AGENT.md ${partSha(entry.parts?.agent)}, ${entry.chars} chars)`;
        break;
      case 'turn.usage': {
        // A count the runtime did not report is absent (t-55bb.1); a turn with none says so.
        // Codex's input count includes its cached tokens; Claude's does not, so the line says which (ALPD §34.1).
        const runtime = String(entry.model ?? '').split(':')[0];
        const cached = entry.cached === undefined ? ''
          : runtime === 'codex' ? ` incl. ${tokens(entry.cached)} cached`
          : runtime === 'claude' ? ` + ${tokens(entry.cached)} cached`
          : `, cached ${tokens(entry.cached)}`;
        const counts = [
          entry.input !== undefined ? `in ${tokens(entry.input)}${cached}` : entry.cached !== undefined ? `cached ${tokens(entry.cached)}` : '',
          entry.output !== undefined ? `out ${tokens(entry.output)}` : '',
          entry.fill !== undefined ? `context ${Math.round(entry.fill * 100)}% of ${tokens(entry.window)}` : '',
        ].filter(Boolean);
        text = `◔ ${entry.agent} turn ${entry.state}: ${counts.length ? counts.join(', ') : 'no token counts reported'}`;
        break;
      }
      case 'context':
        // Before 0.6 the advice came at 60% and 80% of the window (ALPD §35); since, once near compaction (§57).
        text = entry.level === 'soon'
          ? `◔ ${entry.agent} context ${tokens(entry.tokens)}, compacts at ${tokens(entry.compactAt)}: told it is near`
          : `◔ ${entry.agent} context ${entry.percent}% full: ${entry.level === 'now' ? 'told to hand off now' : 'told to plan a handoff'}`;
        break;
      case 'skill':
        // alp_skill saving a skill (name, roles) shares the name with an agent using one (skill, via).
        text = Array.isArray(entry.roles)
          ? `✦ ${entry.agent} saved skill ${entry.name} for ${entry.roles.join(', ')}`
          : `✦ ${entry.agent} uses skill ${entry.skill}${entry.via === 'skill' ? ' (Skill tool)' : ''}`;
        break;
      case 'skill-resource':
        text = `✦ ${entry.agent} ${entry.action === 'run' ? 'runs' : 'reads'} ${entry.skill}/${entry.resource}`;
        break;
      case 'compacted':
        text = entry.failed
          ? `✗ ${entry.agent}'s context could not be compacted${entry.error ? `: ${entry.error}` : ''}`
          : `◑ ${entry.agent}'s context compacted${entry.preTokens !== undefined ? ` from ${tokens(entry.preTokens)}` : ''}${entry.postTokens !== undefined ? ` to ${tokens(entry.postTokens)}` : ''}${entry.trigger === 'manual' ? ' on request' : ''}`;
        break;
      case 'assignment.interrupted':
        text = `⏹ ${entry.agent} ${entry.assignmentId} interrupted: ${entry.reason}; the next alpd continues it`;
        break;
      case 'assignment.recovered':
        text = `↻ ${entry.agent} ${entry.assignmentId} reopened after alpd restarted`;
        break;
      case 'session.restarted':
        text = `↻ ${entry.agent}'s native process stopped (${entry.error}); restart ${entry.restarts}`;
        break;
      case 'session.revived':
        text = `▶ ${entry.agent} running again`;
        break;
      case 'session.revive_failed':
        text = `✗ ${entry.agent} could not be restarted: ${entry.error}`;
        break;
      case 'human.answer':
        text = `↳ ${entry.questionId} ${entry.outcome}${entry.answer !== undefined ? `: ${entry.answer.split('\n')[0].slice(0, 120)}` : ''}`;
        break;
      case 'hook':
        text = entry.skipped ? `↪ ${entry.agent}'s ${entry.on} hook ${entry.hook} skipped: the workspace's hooks are not trusted`
          : `${entry.blocked ? '⛔' : entry.error || entry.exitCode !== 0 || entry.timedOut ? '✗' : '↪'} ${entry.agent}'s ${entry.on} hook ${entry.hook} ${entry.error ? `could not run: ${entry.error}` : entry.timedOut ? 'timed out' : `exit ${entry.exitCode}`}${entry.durationMs !== undefined ? ` in ${duration(entry.durationMs)}` : ''}${entry.blocked ? ', refused it' : ''}${entry.output ? `: ${entry.output.split('\n')[0].slice(0, 120)}` : ''}`;
        break;
      case 'hook.trust':
        text = `${entry.trusted ? '✓ the user trusts' : '✗ the user did not trust'} the hooks of ${entry.project}${entry.outcome ? ` (${entry.outcome})` : ''}`;
        break;
      case 'runtime.slip':
        text = `⚠ ALP could not handle ${entry.agent}'s ${entry.method}: ${entry.error}; the session went on`;
        break;
      default:
        text = `${entry.event}${entry.branch ? ` ${entry.branch}` : ''}${entry.status ? ` ${entry.status}` : ''}`;
    }
    lines.push(`${time}  ${text}`);
  }
  return lines;
}
