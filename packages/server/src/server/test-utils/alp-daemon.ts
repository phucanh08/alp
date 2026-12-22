import { BuiltinPluginLoader } from "../plugins/builtin/index.js";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";

import pino from "pino";
import {
  createAlpDaemon,
  type AlpDaemonConfig,
  type AlpDaemonDependencies,
  type AlpOpenAIConfig,
  type AlpSpeechConfig,
} from "../bootstrap.js";
import type { AgentClient, AgentProvider } from "../agent/agent-sdk-types.js";
import { createTestAgentClients } from "./fake-agent-client.js";
import type { PushNotifications, PushNotificationSender } from "../push/index.js";
import type { AgentProfile } from "@alp/protocol/messages";
import type { TailscaleNetwork } from "../listeners.js";

interface TestAlpDaemonOptions {
  daemonVersion?: string;
  desktopManaged?: boolean;
  downloadTokenTtlMs?: number;
  corsAllowedOrigins?: string[];
  hostnames?: AlpDaemonConfig["hostnames"];
  listen?: string;
  listenPort?: number;
  getTailscaleNetwork?: () => TailscaleNetwork;
  logger?: Parameters<typeof createAlpDaemon>[1];
  mcpEnabled?: boolean;
  mcpDebug?: boolean;
  isDev?: boolean;
  relayEnabled?: boolean;
  relayEndpoint?: string;
  relayUseTls?: boolean;
  relayPublicUseTls?: boolean;
  relayRequireProtectedSecurity?: boolean;
  daemonStatusRpcCapability?: boolean;
  relayConfigCapability?: boolean;
  agentClients?: Partial<Record<AgentProvider, AgentClient>>;
  providerOverrides?: AlpDaemonConfig["providerOverrides"];
  providerCatalogRefreshTimeoutMs?: AlpDaemonConfig["providerCatalogRefreshTimeoutMs"];
  alpHomeRoot?: string;
  workDir?: string;
  cleanup?: boolean;
  openai?: AlpOpenAIConfig;
  // localModelsDir defaults to the local provider's modelsDir, then to a dir under alpHome.
  speech?: Omit<AlpSpeechConfig, "localModelsDir"> & { localModelsDir?: string };
  voiceLlmProvider?: AlpDaemonConfig["voiceLlmProvider"];
  voiceLlmProviderExplicit?: boolean;
  voiceLlmModel?: string | null;
  dictationFinalTimeoutMs?: number;
  auth?: AlpDaemonConfig["auth"];
  pushNotificationSender?: PushNotificationSender;
  pushNotifications?: PushNotifications;
  webUi?: AlpDaemonConfig["webUi"];
  trustedProxies?: AlpDaemonConfig["trustedProxies"];
  agentProfiles?: AgentProfile[];
  autoArchiveAfterMerge?: boolean;
  resumeOnStartup?: boolean;
  resumePrompt?: string;
  pluginsEnabled?: AlpDaemonConfig["pluginsEnabled"];
  pluginRegistryUrl?: AlpDaemonConfig["pluginRegistryUrl"];
  builtinPlugins?: BuiltinPluginLoader;
  lazyTerminalWorker?: boolean;
  usageLimitClock?: NonNullable<Parameters<typeof createAlpDaemon>[2]>["usageLimitClock"];
  plugins?: AlpDaemonConfig["plugins"];
  onLifecycleIntent?: AlpDaemonConfig["onLifecycleIntent"];
  startOwnerListener?: AlpDaemonDependencies["startOwnerListener"];
}

export interface TestAlpDaemon {
  config: AlpDaemonConfig;
  daemon: Awaited<ReturnType<typeof createAlpDaemon>>;
  port: number;
  ownerEndpoint: string | undefined;
  alpHome: string;
  workDir: string;
  close: () => Promise<void>;
}

const TEST_DAEMON_START_TIMEOUT_MS = 20_000;

async function startDaemonWithTimeout(
  daemon: Awaited<ReturnType<typeof createAlpDaemon>>,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeoutHandle = setTimeout(() => {
      const timeoutError = new Error(
        `Timed out starting test daemon after ${timeoutMs}ms`,
      ) as Error & { code?: string };
      timeoutError.code = "TEST_DAEMON_START_TIMEOUT";
      reject(timeoutError);
    }, timeoutMs);

    daemon.start().then(
      () => {
        clearTimeout(timeoutHandle);
        resolve();
        return;
      },
      (error) => {
        clearTimeout(timeoutHandle);
        reject(error);
      },
    );
  });
}

export async function createTestAlpDaemon(
  options: TestAlpDaemonOptions = {},
): Promise<TestAlpDaemon> {
  const maxAttempts = 8;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { config, alpHomeRoot, alpHome, workDir, createdDirs } =
      await prepareTestDaemonConfig(options);
    const logger = options.logger ?? pino({ level: "silent" });
    const daemon = await createAlpDaemon(config, logger, {
      getTailscaleNetwork: options.getTailscaleNetwork,
      builtinPlugins: options.builtinPlugins ?? new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: options.lazyTerminalWorker ?? true,
      usageLimitClock: options.usageLimitClock,
      startOwnerListener: options.startOwnerListener,
      serverFeatureOverrides: {
        daemonStatusRpc: options.daemonStatusRpcCapability,
        relayConfig: options.relayConfigCapability,
      },
    });
    try {
      await startDaemonWithTimeout(daemon, TEST_DAEMON_START_TIMEOUT_MS);
      const listenTarget = daemon.getListenTarget();
      if (!listenTarget || listenTarget.type !== "tcp") {
        throw new Error("Test daemon did not expose a bound TCP listen target");
      }

      const close = async (): Promise<void> => {
        await daemon.stop().catch(() => undefined);
        await daemon.agentManager.flush().catch(() => undefined);
        if (options.cleanup ?? true) {
          await new Promise((r) => setTimeout(r, 50));
          await removeDirs([alpHomeRoot, workDir]);
        }
      };

      return {
        config,
        daemon,
        port: listenTarget.port,
        ownerEndpoint: daemon.getOwnerEndpoint(),
        alpHome,
        workDir,
        close,
      };
    } catch (error) {
      lastError = error;
      await daemon.stop().catch(() => undefined);
      // A failed attempt removes only what it created: a caller-supplied home keeps its serverId.
      await removeDirs(createdDirs);

      if (
        (!isAddressInUseError(error) && !isStartupTimeoutError(error)) ||
        attempt === maxAttempts - 1
      ) {
        throw error;
      }
    }
  }

  throw lastError ?? new Error("Failed to start test daemon");
}

interface PreparedTestDaemonConfig {
  config: AlpDaemonConfig;
  alpHomeRoot: string;
  alpHome: string;
  workDir: string;
  createdDirs: string[];
}

async function removeDirs(dirs: string[]): Promise<void> {
  await Promise.all(dirs.map((dir) => removeTempDir(dir)));
}

async function createTrackedTempDir(prefix: string, createdDirs: string[]): Promise<string> {
  const dir = await createTempDir(prefix, { cleanup: "manual" });
  createdDirs.push(dir);
  return dir;
}

async function prepareTestDaemonConfig(
  options: TestAlpDaemonOptions,
): Promise<PreparedTestDaemonConfig> {
  const createdDirs: string[] = [];
  const alpHomeRoot = options.alpHomeRoot ?? (await createTrackedTempDir("alp-home-", createdDirs));
  const alpHome = path.join(alpHomeRoot, ".alp");
  await mkdir(alpHome, { recursive: true });
  const workDir = options.workDir ?? (await createTrackedTempDir("alp-work-", createdDirs));
  const listenHost = options.listen ?? "127.0.0.1";
  const listenPort = options.listenPort ?? 0;
  const config: AlpDaemonConfig = {
    listen: `${listenHost}:${listenPort}`,
    alpHome,
    daemonVersion: options.daemonVersion,
    desktopManaged: options.desktopManaged,
    corsAllowedOrigins: options.corsAllowedOrigins ?? [],
    hostnames: options.hostnames ?? true,
    mcpEnabled: options.mcpEnabled ?? true,
    mcpDebug: options.mcpDebug ?? false,
    isDev: options.isDev,
    agentClients: options.agentClients ?? createTestAgentClients(),
    providerOverrides: options.providerOverrides,
    providerCatalogRefreshTimeoutMs: options.providerCatalogRefreshTimeoutMs,
    agentStoragePath: path.join(alpHome, "agents"),
    relayEnabled: options.relayEnabled ?? false,
    relayEndpoint: options.relayEndpoint ?? "relay.paseo.sh:443",
    relayUseTls: options.relayUseTls,
    relayPublicUseTls: options.relayPublicUseTls,
    relayRequireProtectedSecurity: options.relayRequireProtectedSecurity,
    appBaseUrl: "https://app.paseo.sh",
    auth: options.auth,
    pushNotificationSender: options.pushNotificationSender,
    pushNotifications: options.pushNotifications,
    webUi: options.webUi,
    trustedProxies: options.trustedProxies,
    openai: options.openai,
    speech: options.speech
      ? {
          ...options.speech,
          localModelsDir:
            options.speech.localModelsDir ??
            options.speech.local?.modelsDir ??
            path.join(alpHome, "models", "local-speech"),
        }
      : undefined,
    voiceLlmProvider: options.voiceLlmProvider ?? null,
    voiceLlmProviderExplicit: options.voiceLlmProviderExplicit ?? false,
    voiceLlmModel: options.voiceLlmModel ?? null,
    dictationFinalTimeoutMs: options.dictationFinalTimeoutMs,
    downloadTokenTtlMs: options.downloadTokenTtlMs,
    agentProfiles: options.agentProfiles,
    autoArchiveAfterMerge: options.autoArchiveAfterMerge,
    resumeOnStartup: options.resumeOnStartup,
    resumePrompt: options.resumePrompt,
    pluginsEnabled: options.pluginsEnabled,
    plugins: options.plugins,
    pluginRegistryUrl: options.pluginRegistryUrl,
    onLifecycleIntent: options.onLifecycleIntent,
  };
  return { config, alpHomeRoot, alpHome, workDir, createdDirs };
}

function isAddressInUseError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "EADDRINUSE";
}

function isStartupTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const record = error as { code?: string };
  return record.code === "TEST_DAEMON_START_TIMEOUT";
}
