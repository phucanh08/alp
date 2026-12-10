import { describe, expect, test } from "vitest";
import { BOT_PREAPPROVED_ALP_TOOLS, botToolPolicyFor } from "./bot-tool-policy.js";
import { applyClaudeToolPolicy } from "./providers/claude/options.js";
import { applyCodexToolPolicy } from "./providers/codex/options.js";
import { permissionRules } from "./providers/opencode/v2/configuration.js";

const BOT = { "alp.bot": "personal-assistant" };

describe("Bot tool policy", () => {
  test("the allow-list is exactly the read-only session and provider tools", () => {
    expect([...BOT_PREAPPROVED_ALP_TOOLS]).toEqual([
      "list_agents",
      "get_agent_status",
      "get_agent_activity",
      "list_workspaces",
      "inspect_workspace",
      "list_hosts",
      "list_providers",
      "list_models",
      "inspect_provider",
    ]);
  });

  test("no state-changing tool is ever in the allow-list", () => {
    const mutating = [
      "create_agent",
      "send_agent_prompt",
      "archive_agent",
      "kill_agent",
      "update_agent",
      "set_agent_mode",
      "cancel_agent",
      "create_schedule",
      "create_workspace",
      "archive_workspace",
      "create_terminal",
      "send_terminal_keys",
      "browser_click",
      "respond_to_permission",
    ];
    for (const tool of mutating) expect(BOT_PREAPPROVED_ALP_TOOLS).not.toContain(tool);
  });

  test("only an agent tagged as the Bot gets grants", () => {
    expect(botToolPolicyFor(undefined)).toBeNull();
    expect(botToolPolicyFor({})).toBeNull();
    expect(botToolPolicyFor({ "alp.bot": "other" })).toBeNull();
    expect(botToolPolicyFor(BOT)?.preapproved).toHaveLength(9);
  });

  test("a Bot tagged for project memory also runs its own memory tools without asking", () => {
    const tools = botToolPolicyFor({ ...BOT, "alp.bot.memory": "project" })?.preapproved.map(
      (entry) => (entry.kind === "mcp" ? entry.tool : entry.kind),
    );
    expect(tools).toEqual([
      ...BOT_PREAPPROVED_ALP_TOOLS,
      "list_project_memory",
      "read_project_memory",
      "write_project_memory",
      "delete_project_memory",
      "read_project_skill",
    ]);
    expect(botToolPolicyFor({ "alp.bot.memory": "project" })).toBeNull();
  });

  const policy = botToolPolicyFor(BOT);
  if (!policy) throw new Error("expected a policy");

  test("Claude (MCP paseo): grants become allowedTools for exactly the preapproved tools", () => {
    expect(applyClaudeToolPolicy({}, policy).allowedTools).toEqual([
      "mcp__paseo__list_agents",
      "mcp__paseo__get_agent_status",
      "mcp__paseo__get_agent_activity",
      "mcp__paseo__list_workspaces",
      "mcp__paseo__inspect_workspace",
      "mcp__paseo__list_hosts",
      "mcp__paseo__list_providers",
      "mcp__paseo__list_models",
      "mcp__paseo__inspect_provider",
    ]);
  });

  test("Codex (MCP paseo): the preapproved tools are approved; other tools stay visible and ask", () => {
    const server = { url: "http://127.0.0.1:6868/mcp/agents" };
    const config = applyCodexToolPolicy({ "mcp_servers.paseo": server }, policy);
    expect(config["mcp_servers.paseo"]).toEqual({
      ...server,
      tools: Object.fromEntries(
        BOT_PREAPPROVED_ALP_TOOLS.map((tool) => [tool, { approval_mode: "approve" }]),
      ),
    });
  });

  test("OpenCode (native paseo_* tools): exactly the allow rules, nothing else", () => {
    expect(permissionRules({ provider: "opencode", cwd: "/tmp", toolPolicy: policy })).toEqual(
      BOT_PREAPPROVED_ALP_TOOLS.map((tool) => ({
        action: `paseo_${tool}`,
        resource: "*",
        effect: "allow",
      })),
    );
  });
});
