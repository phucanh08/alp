import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotRegistry, BotRegistryCorruptError, type BotRecord } from "./registry.js";

const logger = pino({ level: "silent" });

describe("BotRegistry", () => {
  let alpHome: string;
  let home: string;
  let defaultDirectory: string | null;

  const registry = () =>
    new BotRegistry({
      alpHome,
      homeDir: () => home,
      findDefaultDirectory: async () => defaultDirectory,
      logger,
    });
  const filePath = () => join(alpHome, "bots", "bots.json");
  const extra: BotRecord = {
    id: "devops",
    specialty: "deploys",
    provider: "claude",
    model: null,
    projects: [],
    directory: "/x/alp-bots/devops",
  };

  beforeEach(() => {
    alpHome = createTempDirSync("bots-registry-home-", { cleanup: "manual" });
    home = createTempDirSync("bots-registry-user-", { cleanup: "manual" });
    defaultDirectory = null;
  });
  afterEach(() => {
    removeTempDirSync(alpHome);
    removeTempDirSync(home);
  });

  it("builds the default Bot from the existing Bot's directory without touching the disk", async () => {
    defaultDirectory = join(home, "somewhere", "alp-bot");
    const bots = await registry().list();
    expect(bots).toEqual([
      {
        id: "default",
        specialty: "",
        provider: null,
        model: null,
        projects: [],
        directory: defaultDirectory,
      },
    ]);
    expect(existsSync(join(alpHome, "bots"))).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  it("reads a profile file from before the thinking level, as a Bot without one", async () => {
    mkdirSync(join(alpHome, "bots"), { recursive: true });
    const { thinkingOptionId: _unused, ...oldRecord } = { ...extra, thinkingOptionId: null };
    const defaultRecord = { ...oldRecord, id: "default", directory: join(home, "alp-bot") };
    writeFileSync(filePath(), JSON.stringify({ version: 1, bots: [defaultRecord, oldRecord] }));
    const bots = await registry().list();
    expect(bots.map((bot) => bot.id)).toEqual(["default", "devops"]);
    expect(bots[1]?.thinkingOptionId ?? null).toBeNull();
  });

  it("falls back to ~/alp-bot when no Bot agent is alive", async () => {
    expect((await registry().list())[0]?.directory).toBe(join(home, "alp-bot"));
  });

  it("saves the derived default with the first change, and a new instance reads it back", async () => {
    defaultDirectory = join(home, "old-place");
    await registry().mutate((bots) => ({ bots: [...bots, extra], result: null }));
    defaultDirectory = join(home, "a-newer-agent-elsewhere");
    const reopened = await registry().list();
    expect(reopened.map((bot) => bot.id)).toEqual(["default", "devops"]);
    // The saved path wins over what the agents say today.
    expect(reopened[0]?.directory).toBe(join(home, "old-place"));
  });

  it("says whether the profile file exists and can be read", async () => {
    const r = registry();
    expect(await r.isSaved()).toBe(false);
    await r.mutate((bots) => ({ bots, result: undefined }));
    expect(await registry().isSaved()).toBe(true);
    writeFileSync(join(alpHome, "bots", "bots.json"), "{ not json");
    await expect(registry().isSaved()).rejects.toBeInstanceOf(BotRegistryCorruptError);
  });

  it("does not tell the user to remove a broken file without saying what that costs", async () => {
    mkdirSync(join(alpHome, "bots"), { recursive: true });
    writeFileSync(join(alpHome, "bots", "bots.json"), "{ not json");
    const error = await registry()
      .list()
      .catch((caught: unknown) => caught as Error);
    expect(error.message).not.toMatch(/Fix or remove it/);
    expect(error.message).toMatch(/forget every Bot except the default/);
  });

  it("refuses a broken file without changing it", async () => {
    mkdirSync(join(alpHome, "bots"));
    for (const broken of [
      "{ not json",
      JSON.stringify({ version: 2, bots: [] }),
      JSON.stringify({ version: 1, bots: [{ ...extra }] }),
      JSON.stringify({
        version: 1,
        bots: [
          { ...extra, id: "default" },
          { ...extra, id: "default" },
        ],
      }),
      JSON.stringify({ version: 1, bots: [{ ...extra, id: "default", directory: "" }] }),
      JSON.stringify({
        version: 1,
        bots: [{ ...extra, id: "default", directory: "relative/dir" }],
      }),
      JSON.stringify({
        version: 1,
        bots: [
          { ...extra, id: "default", directory: "/x/same" },
          { ...extra, directory: "/x/same/" },
        ],
      }),
    ]) {
      writeFileSync(filePath(), broken);
      await expect(registry().list()).rejects.toBeInstanceOf(BotRegistryCorruptError);
      await expect(
        registry().mutate((bots) => ({ bots: [...bots, extra], result: null })),
      ).rejects.toThrow(/will not overwrite/);
      expect(readFileSync(filePath(), "utf8")).toBe(broken);
    }
  });
});
