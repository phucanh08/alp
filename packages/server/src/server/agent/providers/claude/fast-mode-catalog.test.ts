import * as fs from "node:fs/promises";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeDiscoveryResult, DiscoveredClaudeModel } from "./model-discovery.js";
import { CLAUDE_CODE_2_1_354_MAX_DISCOVERY } from "./test-utils/claude-code-2-1-354-initialize.js";

// What Claude Code 2.1.354 reports on a Claude Max account (see the fixture), one row per model.
const FAST_MODE_BY_MODEL = [
  ["claude-fable-5-2", true],
  ["claude-opus-5-5", true],
  ["claude-opus-5", true],
  ["claude-opus-4-8", true],
  ["claude-opus-5-6", false],
  ["claude-opus-4-7", false],
  ["claude-opus-4-6", false],
  ["claude-sonnet-5-6", false],
  ["claude-haiku-5-5", false],
] as const;

beforeEach(() => {
  // A custom endpoint in the host shell would turn first-party discovery into a gateway catalog.
  vi.stubEnv("ANTHROPIC_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function createConfigDir(): Promise<string> {
  const dir = await createTempDir("alp-claude-fast-");
  await fs.writeFile(path.join(dir, "settings.json"), "{}");
  return dir;
}

function createQueryMock() {
  const launches: Array<{ options: Record<string, unknown> }> = [];
  const queryFactory = vi.fn((input: { options: Record<string, unknown> }) => {
    launches.push(input);
    return {
      close: vi.fn(),
      return: vi.fn(async () => undefined),
      applyFlagSettings: vi.fn(async () => undefined),
      setModel: vi.fn(async () => undefined),
      getContextUsage: vi.fn(async () => undefined),
      [Symbol.asyncIterator]() {
        return { next: async () => ({ value: undefined, done: true as const }) };
      },
    };
  });
  return { queryFactory, launches };
}

async function createClient(input: {
  discoverModels: () => Promise<ClaudeDiscoveryResult>;
  claudeCodeVersion?: string;
}) {
  const configDir = await createConfigDir();
  const { queryFactory, launches } = createQueryMock();
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: queryFactory as never,
    resolveBinary: async () => "/test/claude/bin",
    resolveVersion: async () => input.claudeCodeVersion ?? "2.1.354",
    runtimeSettings: { env: { CLAUDE_CONFIG_DIR: configDir } },
    discoverModels: input.discoverModels,
  });
  const controlKeys = async (model: string) =>
    (await client.listControls({ provider: "claude", cwd: configDir, model })).controls.map(
      (control) => control.key,
    );
  return { client, configDir, launches, controlKeys };
}

function withRows(rows: DiscoveredClaudeModel[], reason?: string): ClaudeDiscoveryResult {
  return {
    claudeCodeVersion: "2.1.354",
    apiProvider: "firstParty",
    ...(reason ? { fastModeDisabledReason: reason } : {}),
    models: rows,
  };
}

const OPUS_5_9: DiscoveredClaudeModel = {
  value: "default",
  resolvedModel: "claude-opus-5-9",
  displayName: "Opus 5.9",
  description: "",
  supportsEffort: true,
  supportedEffortLevels: ["low", "medium", "high", "xhigh"],
  supportsFastMode: true,
};

describe("Claude Fast mode follows the installed Claude Code", () => {
  it.each(FAST_MODE_BY_MODEL)(
    "offers Fast on %s only when Claude Code 2.1.354 reports it (%s)",
    async (model, fast) => {
      const { client, configDir, controlKeys } = await createClient({
        discoverModels: async () => CLAUDE_CODE_2_1_354_MAX_DISCOVERY,
      });
      await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });

      expect((await controlKeys(model)).includes("fast_mode")).toBe(fast);
    },
  );

  it("keeps Fast when Claude Code only waits for the SDK to opt in", async () => {
    const reasons = new Map<string, boolean>();
    for (const reason of ["sdk_opt_in_required", "disabled_by_env"]) {
      const { client, configDir, controlKeys } = await createClient({
        discoverModels: async () => withRows([OPUS_5_9], reason),
      });
      await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });
      reasons.set(reason, (await controlKeys("claude-opus-5-9")).includes("fast_mode"));
    }

    expect(Object.fromEntries(reasons)).toEqual({
      sdk_opt_in_required: true,
      disabled_by_env: false,
    });
  });

  it.each([
    ["discovery fails", { claudeCodeVersion: "2.1.354", failure: "throws" }],
    ["Claude Code is too old to list models", { claudeCodeVersion: "2.1.280", failure: "empty" }],
  ] as const)(
    "falls back to the bundled table with the same Fast answers when %s",
    async (_name, { claudeCodeVersion, failure }) => {
      const { client, configDir, controlKeys } = await createClient({
        claudeCodeVersion,
        discoverModels: async () => {
          if (failure === "throws") throw new Error("discovery unavailable");
          return { models: [] };
        },
      });
      const catalog = await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });
      expect(catalog.incomplete).toBe(true);
      const offered = new Set(catalog.models.map((model) => model.id));

      const answers = [];
      for (const [model, fast] of FAST_MODE_BY_MODEL) {
        // An older Claude Code does not offer the newest models at all.
        if (!offered.has(model)) continue;
        answers.push([model, (await controlKeys(model)).includes("fast_mode"), fast]);
      }
      expect(answers.length).toBeGreaterThan(4);
      expect(answers.filter(([, actual, expected]) => actual !== expected)).toEqual([]);
    },
  );
});

describe("a saved Fast mode on a model without it", () => {
  const saved = (model: string) => ({
    provider: "claude" as const,
    sessionId: "saved-session",
    metadata: { cwd: process.cwd(), model, providerOptions: { fast_mode: true } },
  });

  it.each([
    ["discovered", "claude-opus-5-6", "live"],
    ["bundled", "claude-opus-4-7", "fallback"],
    ["bundled", "claude-opus-5-6", "before discovery"],
  ] as const)(
    "opens a %s %s agent with Fast off (%s catalog)",
    async (_source, model, catalogState) => {
      const { client, configDir, launches } = await createClient({
        discoverModels: async () => {
          if (catalogState === "fallback") throw new Error("discovery unavailable");
          return CLAUDE_CODE_2_1_354_MAX_DISCOVERY;
        },
      });
      if (catalogState !== "before discovery") {
        await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });
      }

      const resumed = await client.resumeSession(saved(model));
      expect(resumed.openOptionsPatch).toEqual({ fast_mode: false });
      await resumed.startTurn("hello");
      expect((launches.at(-1)?.options.settings as { fastMode?: boolean })?.fastMode).not.toBe(
        true,
      );
      await resumed.close();

      // A Bot or a config.json default creates new agents with the same saved option.
      const created = await client.createSession({
        provider: "claude",
        cwd: process.cwd(),
        model,
        providerOptions: { fast_mode: true },
      });
      expect(created.openOptionsPatch).toEqual({ fast_mode: false });
      await created.close();
    },
  );

  it("keeps a saved Fast mode on a model that has it", async () => {
    const { client, configDir } = await createClient({
      discoverModels: async () => CLAUDE_CODE_2_1_354_MAX_DISCOVERY,
    });
    await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });

    const resumed = await client.resumeSession(saved("claude-opus-5-5"));
    expect(resumed.openOptionsPatch ?? {}).toEqual({});
    await resumed.close();
  });

  it("resumes an agent on a model Claude Code no longer lists", async () => {
    const { client, configDir, launches } = await createClient({
      discoverModels: async () => CLAUDE_CODE_2_1_354_MAX_DISCOVERY,
    });
    const catalog = await client.fetchCatalog({ scope: "global", cwd: configDir, force: false });
    expect(catalog.models.map((model) => model.id)).not.toContain("claude-sonnet-4-6");

    const resumed = await client.resumeSession({
      provider: "claude",
      sessionId: "saved-session",
      metadata: { cwd: process.cwd(), model: "claude-sonnet-4-6" },
    });
    await resumed.startTurn("hello");
    expect(launches.at(-1)?.options.model).toBe("claude-sonnet-4-6");
    await resumed.close();
  });
});
