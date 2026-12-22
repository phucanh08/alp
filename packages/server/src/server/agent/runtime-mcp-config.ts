import type { AgentSessionConfig, McpServerConfig } from "./agent-sdk-types.js";

export const ALP_MCP_SERVER_NAME = "paseo";
const ALP_MCP_PATHNAMES = new Set(["/_internal/mcp/agents", "/mcp/agents"]);

export function hasInternalAlpMcpServer(config: AgentSessionConfig): boolean {
  const alpServer = config.mcpServers?.[ALP_MCP_SERVER_NAME];
  return alpServer !== undefined && isInternalAlpMcpServer(alpServer);
}

export function stripInternalAlpMcpServer(config: AgentSessionConfig): AgentSessionConfig {
  const mcpServers = config.mcpServers;
  if (!mcpServers) {
    return config;
  }

  const alpServer = mcpServers[ALP_MCP_SERVER_NAME];
  if (!alpServer || !isInternalAlpMcpServer(alpServer)) {
    return config;
  }

  const nextMcpServers = { ...mcpServers };
  delete nextMcpServers[ALP_MCP_SERVER_NAME];

  const next = { ...config };
  if (Object.keys(nextMcpServers).length > 0) {
    next.mcpServers = nextMcpServers;
  } else {
    delete next.mcpServers;
  }
  return next;
}

export function withRuntimeAlpMcpServer(params: {
  config: AgentSessionConfig;
  mcpBaseUrl: string | null;
  /**
   * Per-agent capability token authenticating the injected connection to the
   * daemon's `/_internal/mcp/agents` endpoint and binding the caller identity server-side.
   */
  mcpAuthToken: string | null;
}): AgentSessionConfig {
  const storedConfig = stripInternalAlpMcpServer(params.config);
  if (!params.mcpBaseUrl || storedConfig.mcpServers?.[ALP_MCP_SERVER_NAME]) {
    return storedConfig;
  }

  return {
    ...storedConfig,
    mcpServers: {
      [ALP_MCP_SERVER_NAME]: {
        type: "http",
        url: params.mcpBaseUrl,
        ...(params.mcpAuthToken
          ? { headers: { Authorization: `Bearer ${params.mcpAuthToken}` } }
          : {}),
      },
      ...storedConfig.mcpServers,
    },
  };
}

function isInternalAlpMcpServer(config: McpServerConfig): boolean {
  if (config.type !== "http" && config.type !== "sse") {
    return false;
  }

  try {
    return ALP_MCP_PATHNAMES.has(new URL(config.url).pathname);
  } catch {
    return false;
  }
}
