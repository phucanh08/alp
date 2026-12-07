import { z } from "zod";
import type { DaemonPermission } from "@alp/protocol/messages";
import type { ProviderAlpToolsPolicy } from "@alp/protocol/provider-config";
import type { AgentManager } from "../agent-manager.js";
import { isAlpToolEnabled } from "../alp-tool-policy.js";
import type { AlpToolDefinition } from "./types.js";
import { addModelVisibleStructuredContent } from "./alp-tool-serialization.js";

const PLUGIN_TOOL_PERMISSION: DaemonPermission = "workspace.write";

export function registerPluginTools(options: {
  agentManager: AgentManager;
  callerAgentId?: string;
  scope: "agent" | "top-level";
  toolsEnabled?: boolean;
  allowedPermissions?: ReadonlySet<DaemonPermission>;
  tools: Map<string, AlpToolDefinition>;
  builtinNames: Set<string>;
  /**
   * Names Alp now provides natively. A plugin tool with one of these names is skipped, so a
   * plugin that shipped the feature earlier does not break the catalog.
   */
  supersededNames?: ReadonlySet<string>;
  policy?: ProviderAlpToolsPolicy;
}): void {
  const {
    agentManager,
    callerAgentId,
    scope,
    toolsEnabled = true,
    allowedPermissions,
    tools,
    builtinNames,
    supersededNames,
    policy,
  } = options;
  if (scope !== "agent" || !callerAgentId || !toolsEnabled) return;
  if (allowedPermissions && !allowedPermissions.has(PLUGIN_TOOL_PERMISSION)) return;
  for (const tool of agentManager.getPluginTools(callerAgentId)) {
    if (supersededNames?.has(tool.name)) continue;
    if (builtinNames.has(tool.name)) {
      throw new Error(
        `Agent tool ${tool.name} from plugin ${tool.pluginId} collides with Alp tool ${tool.name}`,
      );
    }
    if (!isAlpToolEnabled(policy, tool.name)) continue;
    tools.set(tool.name, {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      group: "plugin",
      scope: "agent",
      permission: PLUGIN_TOOL_PERMISSION,
      inputSchema: z.fromJSONSchema(tool.inputSchema),
      async handler(input, { signal }) {
        const result = await agentManager.executePluginTool({
          pluginId: tool.pluginId,
          toolName: tool.name,
          agentId: callerAgentId,
          input,
          signal,
        });
        return addModelVisibleStructuredContent({
          content: result.text === undefined ? [] : [{ type: "text", text: result.text }],
          structuredContent: result.structuredContent,
          isError: result.isError,
        });
      },
    });
  }
}
