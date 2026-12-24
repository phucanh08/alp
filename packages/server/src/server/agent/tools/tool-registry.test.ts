import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { DAEMON_PERMISSIONS } from "@alp/protocol/messages";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createAgentMcpServer } from "../mcp-server.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import type { BrowserToolsBroker } from "../../browser-tools/broker.js";
import type { ChangeRequestWatches } from "../change-request-watches/index.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { BUILTIN_TOOL_METADATA, isToolAllowedInScope } from "./tool-metadata.js";
import { createAlpToolCatalog, type AlpToolHostDependencies } from "./alp-tools.js";
import { serializeAlpToolOutputSchema } from "./alp-tool-serialization.js";
import { createUtracodeLibrary } from "../../utracode/library.js";
import { createWorkerModelResolver } from "../../utracode/workflow/model-resolver.js";

const noCatalog = { listModels: async () => [], availableProviders: async () => undefined };

function createMinimalDeps(
  overrides: Partial<AlpToolHostDependencies> = {},
): AlpToolHostDependencies {
  const pluginTools = [
    {
      pluginId: "demo-plugin",
      pluginInstanceId: "inst-1",
      name: "demo_plugin_tool",
      title: "Demo plugin tool",
      description: "Contributed by plugin",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const agentManager = {
    getAgent: () => ({
      id: "agent-1",
      provider: "codex",
      cwd: "/tmp/repo",
      workspaceId: "ws-1",
      lifecycle: "idle",
      currentModeId: "default",
      availableModes: [],
      config: { title: "Test Agent" },
    }),
    getPluginTools: (agentId: string) => (agentId === "agent-1" ? pluginTools : []),
    executePluginTool: async () => ({ text: "ok" }),
  } as unknown as AgentManager;
  const agentStorage = {
    getAgent: async () => null,
    listAgents: async () => [],
  } as unknown as AgentStorage;
  const providerSnapshotManager = {
    getSnapshot: () => [],
  } as unknown as ProviderSnapshotManager;
  const browserToolsBroker = {
    listBrowserHosts: () => [],
    execute: async () => ({
      requestId: "req-1",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    }),
  } as unknown as BrowserToolsBroker;
  const changeRequestWatches = {
    subscribe: async () => ({}),
    unsubscribe: async () => ({ url: "", removed: true }),
  } as unknown as ChangeRequestWatches;

  return {
    agentManager,
    agentStorage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    browserToolsBroker,
    changeRequestWatches,
    logger: pino({ level: "silent" }),
    ...overrides,
  };
}

describe("Alp Tool Registry grouping, scope, and permission metadata", () => {
  test("every registered tool declares a valid group, scope, and semantic permission", () => {
    const validPermissions = new Set<string>(DAEMON_PERMISSIONS);
    const catalog = createAlpToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        enableVoiceTools: true,
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
            changeRequests: true,
            browser: true,
          },
        },
      }),
    );

    expect(catalog.tools.size).toBeGreaterThan(45);
    for (const tool of catalog.tools.values()) {
      expect([
        "orchestration",
        "schedules",
        "changeRequests",
        "browser",
        "voice",
        "plugin",
        "memory",
        "bot",
      ]).toContain(tool.group);
      expect(["agent", "top-level", "both"]).toContain(tool.scope);
      expect(validPermissions.has(tool.permission)).toBe(true);
    }

    expect(catalog.getTool("create_agent")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.write",
    });
    expect(catalog.getTool("list_agents")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.read",
    });
    expect(catalog.getTool("inspect_workspace")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.read",
    });
    expect(catalog.getTool("list_hosts")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "daemon.read",
    });
    expect(catalog.getTool("create_schedule")).toMatchObject({
      group: "schedules",
      scope: "both",
      permission: "automation.manage",
    });
    expect(catalog.getTool("create_heartbeat")).toMatchObject({
      group: "schedules",
      scope: "agent",
      permission: "automation.manage",
    });
    expect(catalog.getTool("subscribe_change_request")).toMatchObject({
      group: "changeRequests",
      scope: "agent",
      permission: "workspace.read",
    });
    expect(catalog.getTool("browser_list_tabs")).toMatchObject({
      group: "browser",
      scope: "agent",
      permission: "workspace.read",
    });
    expect(catalog.getTool("browser_click")).toMatchObject({
      group: "browser",
      scope: "agent",
      permission: "workspace.write",
    });
    expect(catalog.getTool("speak")).toMatchObject({
      group: "voice",
      scope: "agent",
      permission: "workspace.write",
    });
    expect(catalog.getTool("demo_plugin_tool")).toMatchObject({
      group: "plugin",
      scope: "agent",
      permission: "workspace.write",
    });
  });

  test("filters built-in groups consistently in both native catalog and MCP server adapter", async () => {
    const deps = createMinimalDeps({
      callerAgentId: "agent-1",
      toolsConfig: {
        enabled: true,
        groups: {
          orchestration: false,
          schedules: true,
          changeRequests: false,
          browser: false,
        },
      },
    });
    const catalog = createAlpToolCatalog(deps);
    const mcpServer = await createAgentMcpServer(deps);
    const mcpRegisteredNames = Object.keys(
      (mcpServer as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    ).sort();

    expect([...catalog.tools.keys()].sort()).toEqual(mcpRegisteredNames);
    expect(catalog.getTool("list_agents")).toBeUndefined();
    expect(catalog.getTool("subscribe_change_request")).toBeUndefined();
    expect(catalog.getTool("browser_list_tabs")).toBeUndefined();
    expect(catalog.getTool("create_schedule")).toBeDefined();
    expect(catalog.getTool("create_heartbeat")).toBeDefined();
    expect(catalog.getTool("demo_plugin_tool")).toBeDefined();
  });

  test("keeps voice, project memory, Bot task and plugin tools available when all built-in groups are disabled", () => {
    const catalog = createAlpToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        enableVoiceTools: true,
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: false,
            schedules: false,
            changeRequests: false,
            browser: false,
          },
        },
      }),
    );

    expect([...catalog.tools.keys()].sort()).toEqual([
      "cancel_given_bot_task",
      "delete_project_memory",
      "demo_plugin_tool",
      "give_bot_task",
      "list_bot_tasks",
      "list_given_bot_tasks",
      "list_project_bots",
      "list_project_memory",
      "read_project_memory",
      "report_bot_task",
      "speak",
      "write_project_memory",
    ]);
  });

  test("keeps only speak for an active voice session when master tools.enabled is false", () => {
    const catalog = createAlpToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        enableVoiceTools: true,
        toolsConfig: {
          enabled: false,
          groups: {
            orchestration: true,
            schedules: true,
            changeRequests: true,
            browser: true,
          },
        },
      }),
    );

    expect([...catalog.tools.keys()]).toEqual(["speak"]);
  });

  test("top-level catalog excludes agent-only tools and supports permission filtering for external MCP", () => {
    const fullTopLevel = createAlpToolCatalog(
      createMinimalDeps({
        enableVoiceTools: true,
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
            changeRequests: true,
            browser: true,
          },
        },
      }),
    );

    expect(fullTopLevel.getTool("list_agents")).toBeDefined();
    expect(fullTopLevel.getTool("create_schedule")).toBeDefined();
    expect(fullTopLevel.getTool("create_heartbeat")).toBeUndefined();
    expect(fullTopLevel.getTool("delete_heartbeat")).toBeUndefined();
    expect(fullTopLevel.getTool("subscribe_change_request")).toBeUndefined();
    expect(fullTopLevel.getTool("unsubscribe_change_request")).toBeUndefined();
    expect(fullTopLevel.getTool("browser_list_tabs")).toBeUndefined();
    expect(fullTopLevel.getTool("speak")).toBeUndefined();
    expect(fullTopLevel.getTool("demo_plugin_tool")).toBeUndefined();

    const readOnlyTopLevel = createAlpToolCatalog(
      createMinimalDeps({
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
            changeRequests: true,
            browser: true,
          },
        },
        allowedPermissions: new Set(["daemon.read", "workspace.read"]),
      }),
    );

    expect(readOnlyTopLevel.getTool("list_hosts")).toBeDefined();
    expect(readOnlyTopLevel.getTool("list_agents")).toBeDefined();
    expect(readOnlyTopLevel.getTool("create_agent")).toBeUndefined();
    expect(readOnlyTopLevel.getTool("create_workspace")).toBeUndefined();
    expect(readOnlyTopLevel.getTool("create_schedule")).toBeUndefined();
    for (const tool of readOnlyTopLevel.tools.values()) {
      expect(["daemon.read", "workspace.read"]).toContain(tool.permission);
    }
  });

  test("every typed built-in tool (including list_hosts) declares a serializable outputSchema while schema-less tools omit it", () => {
    const catalog = createAlpToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        enableVoiceTools: true,
        utracode: {
          library: createUtracodeLibrary({ alpHome: "/nonexistent-alp-home" }),
          models: { catalog: noCatalog, resolve: createWorkerModelResolver() },
          workflows: {} as never,
        },
        browserToolsEnabled: true,
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
            changeRequests: true,
            browser: true,
          },
        },
      }),
    );

    const typedBuiltins = [...catalog.tools.values()].filter(
      (tool) => tool.group !== "plugin" && tool.group !== "browser",
    );
    const expectedTypedBuiltinNames = Object.entries(BUILTIN_TOOL_METADATA)
      .filter(([, meta]) => meta.group !== "browser" && isToolAllowedInScope(meta.scope, "agent"))
      .map(([name]) => name)
      .sort();
    expect(typedBuiltins.map((tool) => tool.name).sort()).toEqual(expectedTypedBuiltinNames);

    const missingOutputSchema = typedBuiltins
      .filter((tool) => tool.outputSchema === undefined)
      .map((tool) => tool.name);
    // These native tools return free-form text or workflow-specific results.
    expect(missingOutputSchema.sort()).toEqual([
      "create_worker",
      "create_workflow_maker",
      "read_agent_reference",
      "read_project_skill",
      "read_workflow",
      "read_workflow_result",
      "run_workflow",
    ]);

    for (const tool of typedBuiltins) {
      const serialized = serializeAlpToolOutputSchema(tool);
      if (tool.outputSchema === undefined) {
        expect(serialized).toBeUndefined();
        continue;
      }
      expect(serialized, `${tool.name} outputSchema`).toMatchObject({ type: "object" });
    }

    const pluginTool = catalog.getTool("demo_plugin_tool");
    expect(pluginTool).toBeDefined();
    expect(pluginTool?.outputSchema).toBeUndefined();
    expect(serializeAlpToolOutputSchema(pluginTool!)).toBeUndefined();

    const browserTool = catalog.getTool("browser_list_tabs");
    expect(browserTool).toBeDefined();
    expect(browserTool?.outputSchema).toBeUndefined();
    expect(serializeAlpToolOutputSchema(browserTool!)).toBeUndefined();
  });
});

describe("UtraCode tools", () => {
  const toolsConfig = {
    enabled: true,
    groups: { orchestration: true, schedules: true, changeRequests: true, browser: true },
  };

  test("agent catalogs get the native tools only when the host provides the library", () => {
    const without = createAlpToolCatalog(
      createMinimalDeps({ callerAgentId: "agent-1", toolsConfig }),
    );
    expect(without.getTool("create_worker")).toBeUndefined();
    const withLibrary = createAlpToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig,
        utracode: {
          library: createUtracodeLibrary({ alpHome: "/nonexistent-alp-home" }),
          models: { catalog: noCatalog, resolve: createWorkerModelResolver() },
        },
      }),
    );
    for (const name of ["create_worker", "read_workflow", "read_agent_reference"]) {
      expect(withLibrary.getTool(name)).toMatchObject({ group: "orchestration", scope: "agent" });
    }
    expect(withLibrary.getTool("create_worker")?.permission).toBe("workspace.write");
    expect(withLibrary.getTool("read_workflow")?.permission).toBe("workspace.read");
  });

  test("a plugin that shipped the same tool names earlier is skipped instead of breaking the catalog", () => {
    const base = createMinimalDeps({ callerAgentId: "agent-1", toolsConfig });
    const agentManager = {
      ...(base.agentManager as unknown as Record<string, unknown>),
      getPluginTools: () => [
        {
          pluginId: "utracode",
          pluginInstanceId: "inst-2",
          name: "create_worker",
          title: "Old create_worker",
          description: "from the plugin",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    } as unknown as AlpToolHostDependencies["agentManager"];
    const catalog = createAlpToolCatalog({
      ...base,
      agentManager,
      utracode: {
        library: createUtracodeLibrary({ alpHome: "/nonexistent-alp-home" }),
        models: { catalog: noCatalog, resolve: createWorkerModelResolver() },
      },
    });
    expect(catalog.getTool("create_worker")?.group).toBe("orchestration");
  });
});

describe("UtraCode project layer tools", () => {
  test("a worktree agent saves a workflow and reads a skill at the project root", async () => {
    const { mkdir, readFile, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const rootPath = await createTempDir("alp-project-layer-", { cleanup: "manual" });
    const alpHome = await createTempDir("alp-project-layer-home-", { cleanup: "manual" });
    const worktree = `${rootPath}-worktree`;
    try {
      const base = createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig: { enabled: true, groups: { orchestration: true } },
        utracode: {
          library: createUtracodeLibrary({
            alpHome,
            resolveProjectRoot: async (cwd) => (cwd === worktree ? rootPath : undefined),
          }),
          models: { catalog: noCatalog, resolve: createWorkerModelResolver() },
        },
      });
      const agentManager = {
        ...(base.agentManager as unknown as Record<string, unknown>),
        getAgent: () => ({
          id: "agent-1",
          provider: "codex",
          cwd: worktree,
          workspaceId: "ws-1",
          labels: { "paseo.utracode": "main" },
          lifecycle: "idle",
          currentModeId: "default",
          availableModes: [],
          config: { title: "Test Agent" },
        }),
      } as unknown as AgentManager;
      const catalog = createAlpToolCatalog({
        ...base,
        agentManager,
        workspaceRegistry: {
          get: async () => ({ projectId: "prj-1", metadata: {} }),
        } as unknown as AlpToolHostDependencies["workspaceRegistry"],
      });

      const saved = await catalog.executeTool("write_project_workflow", {
        id: "ship-it",
        description: "Ship a change",
        agent: "implementer",
        content: "# Ship\n\nSteps.",
      });
      expect(saved.isError).toBeFalsy();
      expect(await readFile(join(rootPath, ".alp", "workflows", "ship-it.md"), "utf8")).toContain(
        "description: Ship a change",
      );
      const bypass = await catalog.executeTool("write_project_agent", {
        id: "unattended",
        name: "Unattended",
        description: "Runs alone",
        systemPrompt: "Do it.",
        mode: "bypass",
      });
      expect(bypass.isError).toBe(true);

      await mkdir(join(rootPath, ".alp", "skills", "notes", "references"), { recursive: true });
      await writeFile(
        join(rootPath, ".alp", "skills", "notes", "SKILL.md"),
        "---\nname: notes\ndescription: Write release notes\n---\n\nRead references/format.md.\n",
      );
      await writeFile(join(rootPath, ".alp", "skills", "notes", "references", "format.md"), "H2s.");
      const listed = await catalog.executeTool("read_project_skill", {});
      expect(listed.content[0]?.text).toContain("- notes [project] — Write release notes");
      const read = await catalog.executeTool("read_project_skill", { name: "notes" });
      expect(read.content[0]?.text).toContain("Read references/format.md.");
      expect(read.content[0]?.text).toContain("- references/format.md");
      const file = await catalog.executeTool("read_project_skill", {
        name: "notes",
        file: "references/format.md",
      });
      expect(file.content[0]?.text).toBe("H2s.");
      expect((await catalog.executeTool("read_project_skill", { name: "missing" })).isError).toBe(
        true,
      );

      const command = await catalog.executeTool("write_project_command", {
        name: "review",
        template: "Review $ARGUMENTS.",
      });
      expect(command.isError).toBeFalsy();
      expect(await readFile(join(rootPath, ".alp", "commands", "review.md"), "utf8")).toBe(
        "Review $ARGUMENTS.\n",
      );
      const skill = await catalog.executeTool("write_project_skill", {
        name: "standup",
        description: "Write the daily standup",
        instructions: "List yesterday, today, blockers.",
        files: [{ path: "templates/standup.md", content: "- Yesterday:" }],
      });
      expect(skill.isError).toBeFalsy();
      const standup = await catalog.executeTool("read_project_skill", {
        name: "standup",
        file: "templates/standup.md",
      });
      expect(standup.content[0]?.text).toBe("- Yesterday:");
      const clash = await catalog.executeTool("write_project_skill", {
        name: "review",
        description: "Clash",
        instructions: "x",
      });
      expect(clash.isError).toBe(true);
    } finally {
      await removeTempDir(rootPath);
      await removeTempDir(alpHome);
    }
  });
});

describe("project memory tools", () => {
  async function withProjectRoot(run: (rootPath: string) => Promise<void>) {
    const rootPath = await createTempDir("alp-memory-tools-", { cleanup: "manual" });
    try {
      await run(rootPath);
    } finally {
      await removeTempDir(rootPath);
    }
  }

  function memoryCatalog(
    rootPath: string,
    callerWorkspaceId: string | null = "ws-1",
    metadata?: Record<string, unknown>,
  ) {
    const base = createMinimalDeps();
    const agentManager = {
      ...(base.agentManager as unknown as Record<string, unknown>),
      getAgent: () => ({
        id: "agent-1",
        provider: "codex",
        cwd: `${rootPath}-worktree`,
        workspaceId: callerWorkspaceId ?? undefined,
        labels: {},
        metadata,
        lifecycle: "idle",
        currentModeId: "default",
        availableModes: [],
        config: { title: "Test Agent" },
      }),
    } as unknown as AgentManager;
    return createAlpToolCatalog({
      ...base,
      agentManager,
      callerAgentId: "agent-1",
      workspaceRegistry: {
        get: async (id: string) => (id === "ws-1" ? { projectId: "prj-1", metadata: {} } : null),
      } as unknown as AlpToolHostDependencies["workspaceRegistry"],
      projectRegistry: {
        get: async (id: string) => (id === "prj-1" ? { projectId: "prj-1", rootPath } : null),
        list: async () => [],
      } as unknown as AlpToolHostDependencies["projectRegistry"],
    });
  }

  test("the Bot uses the memory tools only when its app tagged it for project memory", async () => {
    await withProjectRoot(async (rootPath) => {
      const { readFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const bot = { "alp.bot": "personal-assistant" };
      const old = memoryCatalog(rootPath, "ws-1", bot);
      await expect(old.executeTool("list_project_memory", {})).rejects.toThrow(
        /Project memory needs/,
      );
      const tagged = memoryCatalog(rootPath, "ws-1", { ...bot, "alp.bot.memory": "project" });
      await tagged.executeTool("write_project_memory", {
        file: "MEMORY.md",
        content: "- Name: Cafe\n",
      });
      expect(await readFile(join(rootPath, ".alp", "memory", "MEMORY.md"), "utf8")).toBe(
        "- Name: Cafe\n",
      );
    });
  });

  test("write, list, read and delete go to .alp/memory in the project root", async () => {
    await withProjectRoot(async (rootPath) => {
      const { readFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const catalog = memoryCatalog(rootPath);

      await catalog.executeTool("write_project_memory", {
        file: "MEMORY.md",
        content: "- [Style](style.md): reply in Vietnamese\n",
      });
      await catalog.executeTool("write_project_memory", {
        file: "style.md",
        name: "Reply language",
        description: "Answer the user in Vietnamese",
        metadata: { type: "rule" },
        content: "Always reply in Vietnamese.",
      });
      await expect(readFile(join(rootPath, ".alp", "memory", "style.md"), "utf8")).resolves.toBe(
        "---\nname: Reply language\ndescription: Answer the user in Vietnamese\nmetadata:\n  type: rule\n---\n\nAlways reply in Vietnamese.\n",
      );

      const listed = await catalog.executeTool("list_project_memory", {});
      expect(listed.structuredContent).toEqual({
        directory: join(rootPath, ".alp", "memory"),
        index: "- [Style](style.md): reply in Vietnamese\n",
        indexTruncated: false,
        topics: [
          {
            file: "style.md",
            status: "ok",
            name: "Reply language",
            description: "Answer the user in Vietnamese",
            metadata: { type: "rule" },
          },
        ],
      });
      expect(JSON.stringify(listed)).not.toContain("Always reply in Vietnamese.");

      const read = await catalog.executeTool("read_project_memory", { file: "style.md" });
      expect(read.structuredContent).toEqual({
        file: "style.md",
        name: "Reply language",
        description: "Answer the user in Vietnamese",
        metadata: { type: "rule" },
        content: "\nAlways reply in Vietnamese.\n",
      });

      await catalog.executeTool("delete_project_memory", { file: "style.md" });
      const after = await catalog.executeTool("list_project_memory", {});
      expect((after.structuredContent as { topics: unknown[] }).topics).toEqual([]);
    });
  });

  test("a topic header written in content is accepted when the fields are absent", async () => {
    await withProjectRoot(async (rootPath) => {
      const catalog = memoryCatalog(rootPath);
      await catalog.executeTool("write_project_memory", {
        file: "lint.md",
        content: "---\nname: Lint\ndescription: Run lint after changes\n---\nbody\n",
      });
      const read = await catalog.executeTool("read_project_memory", { file: "lint.md" });
      expect(read.structuredContent).toMatchObject({
        name: "Lint",
        description: "Run lint after changes",
      });
    });
  });

  test("bad memory writes are input errors", async () => {
    await withProjectRoot(async (rootPath) => {
      const catalog = memoryCatalog(rootPath);
      const inputError = { name: "AlpToolInputError", status: 400 };
      await expect(
        catalog.executeTool("write_project_memory", {
          file: "../escape.md",
          name: "n",
          description: "d",
          content: "x",
        }),
      ).rejects.toMatchObject(inputError);
      await expect(
        catalog.executeTool("write_project_memory", { file: "topic.md", content: "no metadata" }),
      ).rejects.toThrow(/needs name and description/);
      await expect(
        catalog.executeTool("write_project_memory", {
          file: "MEMORY.md",
          name: "Index",
          content: "x",
        }),
      ).rejects.toThrow(/takes only content/);
      await expect(
        catalog.executeTool("write_project_memory", {
          file: "both.md",
          name: "n",
          description: "d",
          content: "---\nname: n\ndescription: d\n---\nbody",
        }),
      ).rejects.toThrow(/not both/);
      await expect(
        catalog.executeTool("delete_project_memory", { file: "MEMORY.md" }),
      ).rejects.toMatchObject({ name: "AlpToolInputError" });
    });
  });

  test("an agent outside any project workspace cannot use project memory", async () => {
    await withProjectRoot(async (rootPath) => {
      const catalog = memoryCatalog(rootPath, null);
      await expect(catalog.executeTool("list_project_memory", {})).rejects.toThrow(
        /needs an agent that runs in a project workspace/,
      );
    });
  });
});
