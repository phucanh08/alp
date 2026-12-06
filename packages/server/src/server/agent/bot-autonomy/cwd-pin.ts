import { getParentAgentIdFromLabels } from "@alp/protocol/agent-labels";

/**
 * Claude Code keeps the shell's cwd between Bash commands unless this is set, in which case it
 * returns to the project directory after each command. The classifier reads a relative operand in
 * the agent's registered cwd, so it may rely on that only for a worker whose launch carried this.
 */
export const CWD_PIN_ENV = { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1" } as const;

/**
 * Claude agents that another agent created (a parent label, which no agent can write) are
 * launched pinned, by the daemon that launches them. A host that is not ours gets no such env,
 * and only `provider === "claude"` is known to honour it.
 */
export function pinsBashWorkingDirectory(agent: {
  provider: string;
  labels: Record<string, string> | undefined;
}): boolean {
  return agent.provider === "claude" && Boolean(getParentAgentIdFromLabels(agent.labels));
}
