import type { AgentLifecycleStatus } from "@alp/protocol/agent-lifecycle";

/**
 * The Bot edits its own memory during a turn (for example when the user renames it), so the app
 * re-reads MEMORY.md each time a Bot turn ends: the status leaves "running" for any settled state.
 */
export function shouldRefreshBotMemory(
  previous: AgentLifecycleStatus | null,
  next: AgentLifecycleStatus | null,
): boolean {
  return previous === "running" && next !== null && next !== "running";
}
