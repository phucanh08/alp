import type { z } from "zod";
import type { BuiltInToolGroup, DaemonPermission } from "@alp/protocol/messages";
import type { ProviderAlpToolsPolicy } from "@alp/protocol/provider-config";

// "memory" and "bot" are not configurable groups: project memory tools follow the agent tool
// switch alone, and the Bot's task tools only answer to a Bot's own agent.
export type AlpToolGroup = BuiltInToolGroup | "voice" | "plugin" | "memory" | "bot";
export type AlpToolScope = "agent" | "top-level" | "both";

export class AlpToolInputError extends Error {
  readonly status = 400;

  constructor(
    message: string,
    readonly issues?: z.ZodError["issues"],
  ) {
    super(message);
    this.name = "AlpToolInputError";
  }
}

export interface AlpToolExecutionContext {
  signal?: AbortSignal;
  sendUpdate?: (update: AlpToolResult) => void;
  /** Tells the caller the tool is still working. Absent when the caller did not ask for progress. */
  notifyProgress?: () => void;
}

export interface AlpToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface AlpToolConfig {
  title?: string;
  description?: string;
  inputSchema?: z.ZodRawShape | z.ZodType;
  outputSchema?: z.ZodRawShape;
}

export interface AlpToolDefinition extends AlpToolConfig {
  name: string;
  description: string;
  group: AlpToolGroup;
  scope: AlpToolScope;
  permission: DaemonPermission;
  handler: (input: unknown, context: AlpToolExecutionContext) => Promise<AlpToolResult>;
}

export interface AlpToolCatalog {
  tools: ReadonlyMap<string, AlpToolDefinition>;
  getTool(name: string): AlpToolDefinition | undefined;
  executeTool(
    name: string,
    input: unknown,
    context?: AlpToolExecutionContext,
  ): Promise<AlpToolResult>;
}

export interface AlpToolRuntimeContext {
  callerAgentId?: string;
  alpToolPolicy?: ProviderAlpToolsPolicy;
  enableVoiceTools?: boolean;
  voiceOnly?: boolean;
}

export type AlpToolCatalogFactory = (
  context: AlpToolRuntimeContext,
) => AlpToolCatalog | Promise<AlpToolCatalog>;
