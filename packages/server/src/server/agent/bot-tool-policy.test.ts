import { describe, expect, test } from "vitest";
import {
  BOT_PREAPPROVED_ALP_TOOLS,
  BOT_TASK_TOOLS,
  MAIN_BOT_TASK_TOOLS,
  botIdOf,
  botToolPolicyFor,
  isBotAgentMetadata,
  launchToolPolicyFor,
  usesBotProjectMemory,
} from "./bot-tool-policy.js";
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
    expect(botToolPolicyFor(BOT)?.preapproved).toHaveLength(11);
  });

  test("an agent that is not a Bot gets the Main's task tools, and a Bot does not", () => {
    expect([...MAIN_BOT_TASK_TOOLS]).toEqual([
      "list_project_bots",
      "give_bot_task",
      "list_given_bot_tasks",
      "cancel_given_bot_task",
    ]);
    const toolsOf = (metadata: Record<string, unknown>) =>
      launchToolPolicyFor(metadata).preapproved.map((entry) =>
        entry.kind === "mcp" ? entry.tool : entry.kind,
      );
    expect(toolsOf({})).toEqual([...MAIN_BOT_TASK_TOOLS]);
    expect(toolsOf({ "alp.bot": "other" })).toEqual([...MAIN_BOT_TASK_TOOLS]);
    // A Bot keeps its own grants and never gets the Main's, so it cannot hand its work on.
    for (const bot of [
      BOT,
      { "alp.bot": "specialist", "alp.bot-id": "devops" },
      { "alp.bot": "specialist" },
    ]) {
      for (const tool of MAIN_BOT_TASK_TOOLS) expect(toolsOf(bot)).not.toContain(tool);
    }
    // The Bot's own policy is still only for a Bot.
    expect(botToolPolicyFor({})).toBeNull();
  });

  test("a policy that refuses what it does not list is not widened with the Main's tools; a Bot's does not change", () => {
    const deny = {
      preapproved: [{ kind: "mcp" as const, server: "hub", tool: "finish_execution" }],
      unmatched: "deny" as const,
    };
    expect(launchToolPolicyFor({}, deny)).toEqual({ preapproved: [] });
    expect(launchToolPolicyFor({ "alp.bot": "other" }, deny)).toEqual({ preapproved: [] });
    for (const own of [
      undefined,
      { preapproved: [] },
      { preapproved: [], unmatched: "ask" as const },
    ]) {
      expect(launchToolPolicyFor({}, own).preapproved).toHaveLength(MAIN_BOT_TASK_TOOLS.length);
    }
    expect(launchToolPolicyFor(BOT, deny)).toEqual(botToolPolicyFor(BOT));
  });

  test("a specialist with no valid id has a Bot's limits but no task tools", () => {
    const tools = botToolPolicyFor({ "alp.bot": "specialist" })?.preapproved.map((entry) =>
      entry.kind === "mcp" ? entry.tool : entry.kind,
    );
    expect(tools).not.toContain("report_bot_task");
    expect(tools).not.toContain("list_bot_tasks");
  });

  test("a specialist gets the same read tools and its memory tools without a layout tag", () => {
    const specialist = { "alp.bot": "specialist", "alp.bot-id": "devops" };
    const tools = botToolPolicyFor(specialist)?.preapproved.map((entry) =>
      entry.kind === "mcp" ? entry.tool : entry.kind,
    );
    expect(tools).toEqual([
      ...BOT_PREAPPROVED_ALP_TOOLS,
      "list_project_memory",
      "read_project_memory",
      "write_project_memory",
      "delete_project_memory",
      "read_project_skill",
      "list_bot_tasks",
      "report_bot_task",
    ]);
    // Even a specialist with a broken id keeps the limits and the read tools of a Bot.
    expect(botToolPolicyFor({ "alp.bot": "specialist" })).not.toBeNull();
  });

  describe("Bot identity", () => {
    test("personal-assistant is always the default Bot, whatever id it carries", () => {
      expect(botIdOf({ "alp.bot": "personal-assistant" })).toBe("default");
      expect(botIdOf({ "alp.bot": "personal-assistant", "alp.bot-id": "devops" })).toBe("default");
      expect(botIdOf({ "alp.bot": "personal-assistant", "alp.bot-id": "" })).toBe("default");
    });

    test("a specialist is its alp.bot-id, and nothing without a valid one", () => {
      expect(botIdOf({ "alp.bot": "specialist", "alp.bot-id": "devops" })).toBe("devops");
      for (const id of [undefined, "", "default", "Dev Ops", "../x", 7, null]) {
        expect(botIdOf({ "alp.bot": "specialist", "alp.bot-id": id })).toBeNull();
      }
    });

    test("an id without the tag, or with an unknown tag, is no Bot", () => {
      expect(botIdOf({ "alp.bot-id": "devops" })).toBeNull();
      expect(botIdOf({ "alp.bot": "other", "alp.bot-id": "devops" })).toBeNull();
      expect(botIdOf(undefined)).toBeNull();
      expect(isBotAgentMetadata({ "alp.bot-id": "devops" })).toBe(false);
    });

    test("both tags are Bots, so every limit on the Bot covers a specialist", () => {
      expect(isBotAgentMetadata({ "alp.bot": "personal-assistant" })).toBe(true);
      expect(isBotAgentMetadata({ "alp.bot": "specialist", "alp.bot-id": "devops" })).toBe(true);
      expect(isBotAgentMetadata({ "alp.bot": "specialist" })).toBe(true);
    });

    test("project memory: a specialist always, the default Bot only when tagged", () => {
      expect(usesBotProjectMemory({ "alp.bot": "specialist", "alp.bot-id": "devops" })).toBe(true);
      expect(usesBotProjectMemory({ "alp.bot": "personal-assistant" })).toBe(false);
      expect(
        usesBotProjectMemory({ "alp.bot": "personal-assistant", "alp.bot.memory": "project" }),
      ).toBe(true);
      expect(usesBotProjectMemory({ "alp.bot.memory": "project" })).toBe(false);
    });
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
      "list_bot_tasks",
      "report_bot_task",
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
      "mcp__paseo__list_bot_tasks",
      "mcp__paseo__report_bot_task",
    ]);
  });

  test("Codex (MCP paseo): the preapproved tools are approved; other tools stay visible and ask", () => {
    const server = { url: "http://127.0.0.1:6868/mcp/agents" };
    const config = applyCodexToolPolicy({ "mcp_servers.paseo": server }, policy);
    expect(config["mcp_servers.paseo"]).toEqual({
      ...server,
      tools: Object.fromEntries(
        [...BOT_PREAPPROVED_ALP_TOOLS, ...BOT_TASK_TOOLS].map((tool) => [
          tool,
          { approval_mode: "approve" },
        ]),
      ),
    });
  });

  test("OpenCode (native paseo_* tools): exactly the allow rules, nothing else", () => {
    expect(permissionRules({ provider: "opencode", cwd: "/tmp", toolPolicy: policy })).toEqual(
      [...BOT_PREAPPROVED_ALP_TOOLS, ...BOT_TASK_TOOLS].map((tool) => ({
        action: `paseo_${tool}`,
        resource: "*",
        effect: "allow",
      })),
    );
  });
});
