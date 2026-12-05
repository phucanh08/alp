import type { ModelCatalog } from "./model-resolver.js";

export interface ChildRequest {
  parentId: string;
  workspaceId: string;
  title: string;
  prompt: string;
  systemPrompt: string;
  /** `provider/model`. */
  providerModel: string;
  thinkingOptionId?: string;
  modeId?: string;
  labels: Record<string, string>;
  /** Hard tool limits for the provider (Claude `disallowedTools`). */
  providerOptions?: { disallowedTools: string[] };
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface TurnOutcome {
  status: "idle" | "error" | "permission" | "timeout";
  lastMessage: string | null;
  error?: string;
}

export interface ChildState {
  archived: boolean;
  closed: boolean;
  lastError?: string;
  usage?: Usage;
  pendingPermissions: { id: string; name: string }[];
}

export interface WorkflowNotice {
  recipientId: string;
  text: string;
  /** The agent the notice is about; defaults to the recipient. */
  sourceAgentId?: string;
  messageId?: string;
  event?: "permission-required";
}

export interface AgentLineage {
  workspaceId: string | undefined;
  parentId: string | undefined;
}

/** What the workflow runner needs from the daemon. The daemon provides it; tests provide fakes. */
export interface WorkflowHost extends ModelCatalog {
  createChild(request: ChildRequest): Promise<{ id: string }>;
  /** Waits for the child's current turn to settle, or for the timeout. Never throws on abort. */
  awaitTurn(id: string, options: { timeoutMs: number; signal: AbortSignal }): Promise<TurnOutcome>;
  childState(id: string): Promise<ChildState | undefined>;
  /** Sends a follow-up prompt and resolves once the child's next turn has started. */
  sendFollowUp(id: string, text: string, signal: AbortSignal): Promise<void>;
  archive(id: string): Promise<void>;
  notify(notice: WorkflowNotice): Promise<void>;
  lineage(agentId: string): Promise<AgentLineage | undefined>;
  /** IDs of the live agents a run started, for linking from the UI. */
  agentsOfRun(runId: string): string[];
}
