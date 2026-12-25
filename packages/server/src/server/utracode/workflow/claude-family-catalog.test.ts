import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { isPlatform } from "../../../test-utils/platform.js";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import { ClaudeAgentClient } from "../../agent/providers/claude/agent.js";
import type { ClaudeDiscoveryResult } from "../../agent/providers/claude/model-discovery.js";
import { CLAUDE_CODE_2_1_354_MAX_DISCOVERY } from "../../agent/providers/claude/test-utils/claude-code-2-1-354-initialize.js";
import { createFakeClaudeExecutable } from "../../agent/providers/claude/test-utils/fake-claude-executable.js";
import { createDaemonModelCatalog } from "./daemon-host.js";
import { createWorkerModelResolver } from "./model-resolver.js";

const NO_BUILTINS = Object.fromEntries(
  ["claude", "codex", "copilot", "opencode", "pi", "omp"].map((id) => [id, { enabled: false }]),
);

// The newest model of each family on a Claude Max account with Claude Code 2.1.354.
const NEWEST = {
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
};

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The daemon's Claude catalog as a UtraCode launch reads it, with discovery answered by the test. */
async function launchCatalog(input: {
  discoverModels: () => Promise<ClaudeDiscoveryResult>;
  resolveVersion?: () => Promise<string>;
}) {
  const configDir = await createTempDir("alp-utracode-claude-");
  // The fake answers availability; discovery and the version come from the test.
  const claude = await createFakeClaudeExecutable(configDir, []);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    runtimeSettings: {
      command: { mode: "replace", argv: [claude.path] },
      env: { CLAUDE_CONFIG_DIR: configDir },
    },
    discoverModels: input.discoverModels,
    ...(input.resolveVersion ? { resolveVersion: input.resolveVersion } : {}),
  });
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: { ...NO_BUILTINS, claude: { enabled: true } },
    extraClients: { claude: client },
  });
  onTestFinished(async () => {
    await manager.shutdown();
    manager.destroy();
  });
  const catalog = createDaemonModelCatalog(manager);
  const resolve = createWorkerModelResolver();
  return {
    async family(name: keyof typeof NEWEST) {
      const result = await resolve(catalog, "claude", name, "medium");
      expect(result.error).toBeUndefined();
      return result.config?.model;
    },
  };
}

async function newestByFamily(launch: Awaited<ReturnType<typeof launchCatalog>>) {
  const resolved: Record<string, string | undefined> = {};
  for (const name of Object.keys(NEWEST) as (keyof typeof NEWEST)[]) {
    resolved[name] = await launch.family(name);
  }
  return resolved;
}

// The fake claude is a shebang script.
describe.skipIf(isPlatform("win32"))(
  "UtraCode resolves Claude families from the live catalog",
  () => {
    test("with discovery answering at once", async () => {
      const launch = await launchCatalog({
        discoverModels: async () => CLAUDE_CODE_2_1_354_MAX_DISCOVERY,
      });

      expect(await newestByFamily(launch)).toEqual(NEWEST);
    });

    test("with discovery still running when the launch asks", async () => {
      const answer = Promise.withResolvers<ClaudeDiscoveryResult>();
      let probes = 0;
      const launch = await launchCatalog({
        discoverModels: () => {
          probes += 1;
          return answer.promise;
        },
      });

      const opus = launch.family("opus");
      await vi.waitFor(() => expect(probes).toBe(1));
      answer.resolve(CLAUDE_CODE_2_1_354_MAX_DISCOVERY);

      expect(await opus).toBe(NEWEST.opus);
      expect(await newestByFamily(launch)).toEqual(NEWEST);
    });

    test.each([
      ["the version is known", async () => "2.1.354"],
      [
        "the version is unknown too",
        async (): Promise<string> => {
          throw new Error("claude --version failed");
        },
      ],
    ])("with discovery failing and %s", async (_name, resolveVersion) => {
      const launch = await launchCatalog({
        discoverModels: async () => {
          throw new Error("Claude model discovery timed out");
        },
        resolveVersion,
      });

      expect(await newestByFamily(launch)).toEqual(NEWEST);
    });
  },
);
