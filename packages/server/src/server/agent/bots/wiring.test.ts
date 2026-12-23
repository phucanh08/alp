import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotAutonomyStore } from "../bot-autonomy/store.js";
import { createBotProfiles } from "./wiring.js";

const logger = pino({ level: "silent" });

const agent = (id: string, cwd: string, createdAt: string, metadata: Record<string, string>) => ({
  id,
  cwd,
  createdAt,
  metadata,
});

describe("createBotProfiles", () => {
  let alpHome: string;
  let home: string;

  beforeEach(() => {
    alpHome = createTempDirSync("bots-wiring-alp-", { cleanup: "manual" });
    home = createTempDirSync("bots-wiring-home-", { cleanup: "manual" });
  });
  afterEach(() => {
    removeTempDirSync(alpHome);
    removeTempDirSync(home);
  });

  it("takes the default Bot's directory from its oldest live agent, ignoring specialists and plain agents", async () => {
    const agents = [
      agent("newer", "/b/newer", "2026-02-01T00:00:00.000Z", { "alp.bot": "personal-assistant" }),
      agent("older", "/b/older", "2026-01-01T00:00:00.000Z", { "alp.bot": "personal-assistant" }),
      agent("oldest-specialist", "/s", "2025-01-01T00:00:00.000Z", {
        "alp.bot": "specialist",
        "alp.bot-id": "devops",
      }),
      agent("plain", "/p", "2024-01-01T00:00:00.000Z", {}),
    ];
    const service = createBotProfiles({
      alpHome,
      homeDir: () => home,
      agentManager: { archiveAgentForClient: vi.fn() },
      agentStorage: { listActive: async () => agents as never },
      autonomyStore: new BotAutonomyStore({ alpHome, logger }),
      cancelBotTasks: async () => {},
      logger,
    });
    expect((await service.list())[0]?.directory).toBe("/b/older");
  });

  it("removing a Bot archives only that Bot's live agents and revokes only its grants", async () => {
    const archive = vi.fn(async () => ({ archivedAt: "now" }));
    const store = new BotAutonomyStore({ alpHome, logger });
    const agents = [
      agent("ops-chat", "/o", "2026-01-01T00:00:00.000Z", {
        "alp.bot": "specialist",
        "alp.bot-id": "devops",
      }),
      agent("other-chat", "/r", "2026-01-01T00:00:00.000Z", {
        "alp.bot": "specialist",
        "alp.bot-id": "research",
      }),
      agent("default-chat", "/d", "2026-01-01T00:00:00.000Z", {
        "alp.bot": "personal-assistant",
        "alp.bot-id": "devops",
      }),
    ];
    const service = createBotProfiles({
      alpHome,
      homeDir: () => home,
      agentManager: { archiveAgentForClient: archive },
      agentStorage: { listActive: async () => agents as never },
      autonomyStore: store,
      cancelBotTasks: async () => {},
      logger,
    });
    const bot = await service.create({ name: "DevOps" });
    await store.create({ botId: bot.id, serverId: "s", directory: "/a", createdBy: "c" });
    const keep = await store.create({ serverId: "s", directory: "/b", createdBy: "c" });

    await service.remove(bot.id, "client:app");

    // Archived twice (before and after the profile goes), and never anyone else's agent.
    expect(new Set(archive.mock.calls.map((call) => call[0]))).toEqual(new Set(["ops-chat"]));
    expect(await store.list(bot.id)).toEqual([]);
    expect(await store.list("default")).toEqual([keep]);
    // The Bot leaves the registry; its directory and memory stay on disk.
    expect(existsSync(join(bot.directory, ".alp", "memory", "MEMORY.md"))).toBe(true);
  });
});
