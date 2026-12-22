import { describe, expect, test } from "vitest";

import type { AgentSessionConfig } from "./agent-sdk-types.js";
import {
  hasInternalAlpMcpServer,
  stripInternalAlpMcpServer,
  withRuntimeAlpMcpServer,
} from "./runtime-mcp-config.js";

const BASE_CONFIG: AgentSessionConfig = {
  provider: "claude",
  cwd: "/tmp/agent",
};

describe("withRuntimeAlpMcpServer", () => {
  test("injects the alp MCP server without callerAgentId in the URL and with a bearer header", () => {
    const result = withRuntimeAlpMcpServer({
      config: BASE_CONFIG,
      mcpBaseUrl: "http://127.0.0.1:6868/_internal/mcp/agents",
      mcpAuthToken: "cap-token",
    });

    expect(result.mcpServers?.paseo).toEqual({
      type: "http",
      url: "http://127.0.0.1:6868/_internal/mcp/agents",
      headers: { Authorization: "Bearer cap-token" },
    });
    expect(hasInternalAlpMcpServer(result)).toBe(true);
  });

  test("omits the header when no token is available", () => {
    const result = withRuntimeAlpMcpServer({
      config: BASE_CONFIG,
      mcpBaseUrl: "http://127.0.0.1:6868/_internal/mcp/agents",
      mcpAuthToken: null,
    });

    expect(result.mcpServers?.paseo).toEqual({
      type: "http",
      url: "http://127.0.0.1:6868/_internal/mcp/agents",
    });
  });

  test("does not inject when no MCP base URL is configured", () => {
    const result = withRuntimeAlpMcpServer({
      config: BASE_CONFIG,
      mcpBaseUrl: null,
      mcpAuthToken: "cap-token",
    });

    expect(result.mcpServers).toBeUndefined();
    expect(hasInternalAlpMcpServer(result)).toBe(false);
  });

  test("strips internal alp MCP servers with or without query params and bearer headers", () => {
    const strippedNew = stripInternalAlpMcpServer({
      ...BASE_CONFIG,
      mcpServers: {
        paseo: {
          type: "http",
          url: "http://127.0.0.1:6868/_internal/mcp/agents",
          headers: { Authorization: "Bearer secret-agent-token" },
        },
        custom: {
          type: "stdio",
          command: "custom-mcp",
        },
      },
    });
    expect(strippedNew.mcpServers).toEqual({
      custom: { type: "stdio", command: "custom-mcp" },
    });

    const strippedLegacy = stripInternalAlpMcpServer({
      ...BASE_CONFIG,
      mcpServers: {
        paseo: {
          type: "http",
          url: "http://127.0.0.1:6868/mcp/agents?callerAgentId=agent-1",
          headers: { Authorization: "Bearer legacy-token" },
        },
      },
    });
    expect(strippedLegacy.mcpServers).toBeUndefined();
  });
});
