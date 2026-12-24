import { describe, expect, it } from "vitest";
import { DaemonRpcError } from "@alp/client";
import { checkCustomMcpUrl, mcpErrorMessage } from "./presentation";

describe("custom MCP URL check", () => {
  it("accepts an HTTPS or loopback origin and an empty field", () => {
    expect(checkCustomMcpUrl("https://mcp.example.com")).toBeNull();
    expect(checkCustomMcpUrl("https://mcp.example.com/")).toBeNull();
    expect(checkCustomMcpUrl("http://localhost:8080")).toBeNull();
    expect(checkCustomMcpUrl("  ")).toBeNull();
  });

  it("names what the daemon would refuse", () => {
    expect(checkCustomMcpUrl("mcp.example.com")).toBe("invalid");
    expect(checkCustomMcpUrl("http://mcp.example.com")).toBe("scheme");
    expect(checkCustomMcpUrl("https://mcp.example.com/mcp")).toBe("path");
    expect(checkCustomMcpUrl("https://mcp.example.com/?a=1")).toBe("path");
    expect(checkCustomMcpUrl("https://user:pw@mcp.example.com")).toBe("path");
  });
});

describe("MCP Server error message", () => {
  it("drops the requestType and code the client adds for logs", () => {
    const error = new DaemonRpcError({
      requestId: "r1",
      error: "The public URL must be an origin like https://mcp.example.com, without a path.",
      requestType: "mcp_server.configure.request",
      code: "invalid_config",
    });
    expect(error.message).toContain("requestType=");
    expect(mcpErrorMessage(error)).toBe(
      "The public URL must be an origin like https://mcp.example.com, without a path.",
    );
    expect(mcpErrorMessage(new Error("plain"))).toBe("plain");
  });
});
