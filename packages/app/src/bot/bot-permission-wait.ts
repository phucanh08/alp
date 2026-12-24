import type { Agent } from "@/stores/session-store";
import { botIdOfAgent, isBotAgent } from "./bot-agent";

/**
 * The Bots that wait for the user to allow something: their live agent has a permission request
 * open (a shell command, an edit outside the project). The app already holds this per agent; the
 * daemon's task states do not know it, so a running task of such a Bot reads as waiting. One entry
 * per Bot however many requests are open.
 */
export function botsAwaitingPermission(
  agents: Iterable<Agent>,
  pending: Iterable<{ agentId: string }> = [],
): ReadonlySet<string> {
  // The agent's own list can be empty for an agent restored from the local cache, while the
  // session's list of open requests still has the request: either one counts.
  const withRequest = new Set<string>();
  for (const request of pending) withRequest.add(request.agentId);
  const waiting = new Set<string>();
  for (const agent of agents) {
    if (!isBotAgent(agent)) continue;
    if (agent.pendingPermissions.length === 0 && !withRequest.has(agent.id)) continue;
    const botId = botIdOfAgent(agent);
    if (botId) waiting.add(botId);
  }
  return waiting;
}

/** A running task whose Bot waits for permission: it is stopped until the user answers. */
export function isTaskAwaitingPermission(
  task: { botId: string; status: string },
  awaiting: ReadonlySet<string>,
): boolean {
  return task.status === "running" && awaiting.has(task.botId);
}
