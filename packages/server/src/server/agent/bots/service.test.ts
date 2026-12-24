import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotRegistry } from "./registry.js";
import { BotProfileService, BotRequestError, slugForBotName } from "./service.js";

const logger = pino({ level: "silent" });

const idsOf = (bots: { id: string }[]) => bots.map((bot) => bot.id);

/** Every file under `root` with its content, so a test can prove nothing changed. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      // Keys are "/"-separated on every platform, so expectations read the same on Windows.
      else out[`/${relative(root, full).split(sep).join("/")}`] = readFileSync(full, "utf8");
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

describe("BotProfileService", () => {
  let alpHome: string;
  let home: string;
  let project: string;
  let archiveBotAgents: ReturnType<typeof vi.fn>;
  let revokeBotGrants: ReturnType<typeof vi.fn>;
  let cancelBotTasks: ReturnType<typeof vi.fn>;
  let defaultDirectory: string | null;

  const build = () =>
    new BotProfileService({
      registry: new BotRegistry({
        alpHome,
        homeDir: () => home,
        findDefaultDirectory: async () => defaultDirectory,
        logger,
      }),
      homeDir: () => home,
      removal: { archiveBotAgents, revokeBotGrants, cancelBotTasks },
      logger,
    });
  let service: BotProfileService;

  beforeEach(() => {
    alpHome = createTempDirSync("bots-service-alp-", { cleanup: "manual" });
    home = realpathSync(createTempDirSync("bots-service-home-", { cleanup: "manual" }));
    project = realpathSync(createTempDirSync("bots-service-project-", { cleanup: "manual" }));
    archiveBotAgents = vi.fn(async () => {});
    revokeBotGrants = vi.fn(async () => {});
    cancelBotTasks = vi.fn(async () => {});
    defaultDirectory = null;
    service = build();
  });
  afterEach(() => {
    removeTempDirSync(alpHome);
    removeTempDirSync(home);
    removeTempDirSync(project);
  });

  describe("a machine that only has the old Bot", () => {
    it("lists one default Bot with the old name, icon and directory and writes nothing", async () => {
      const old = join(home, "alp-bot");
      mkdirSync(join(old, ".alp", "memory"), { recursive: true });
      writeFileSync(
        join(old, ".alp", "memory", "MEMORY.md"),
        "# Bot memory\n\n- Name: Mia\n- Icon: 🦊\n\n## Topics\n\n- [about](about.md): you\n",
      );
      defaultDirectory = old;
      const beforeHome = snapshot(home);
      const beforeAlp = snapshot(alpHome);

      expect(await service.list()).toEqual([
        {
          id: "default",
          name: "Mia",
          icon: "🦊",
          specialty: "",
          provider: null,
          model: null,
          thinkingOptionId: null,
          projects: [],
          directory: old,
        },
      ]);
      expect(snapshot(home)).toEqual(beforeHome);
      expect(snapshot(alpHome)).toEqual(beforeAlp);
      expect(existsSync(join(home, "alp-bots"))).toBe(false);
    });

    it("reads the identity from the old root file until the daemon has moved it", async () => {
      const old = join(home, "alp-bot");
      mkdirSync(old);
      writeFileSync(join(old, "MEMORY.md"), "# Bot memory\n\n- Name: Old\n- Icon: none\n");
      defaultDirectory = old;
      expect(await service.list()).toMatchObject([{ name: "Old", icon: null }]);
    });

    it("lists an unnamed Bot when no memory exists yet", async () => {
      expect(await service.list()).toMatchObject([
        { id: "default", name: null, icon: null, directory: join(home, "alp-bot") },
      ]);
    });
  });

  describe("create", () => {
    it("makes the directory, the memory with name and icon, and the profile, and survives a restart", async () => {
      const bot = await service.create({
        name: "  DevOps  ",
        icon: "🚀",
        specialty: "Deploys and CI",
        provider: "claude",
        model: "sonnet",
        projects: [project],
      });
      expect(bot).toEqual({
        id: "devops",
        name: "DevOps",
        icon: "🚀",
        specialty: "Deploys and CI",
        provider: "claude",
        model: "sonnet",
        thinkingOptionId: null,
        projects: [project],
        directory: join(home, "alp-bots", "devops"),
      });
      const memory = readFileSync(join(bot.directory, ".alp", "memory", "MEMORY.md"), "utf8");
      expect(memory).toContain("- Name: DevOps");
      expect(memory).toContain("- Icon: 🚀");
      // The memory folder is kept out of git like every project memory.
      expect(readFileSync(join(bot.directory, ".alp", "memory", ".gitignore"), "utf8")).toBe("*\n");

      const restarted = build();
      expect(idsOf(await restarted.list())).toEqual(["default", "devops"]);
      expect((await restarted.list())[1]).toEqual(bot);
    });

    it("keeps the default Bot first and its old directory untouched", async () => {
      const old = join(home, "alp-bot");
      mkdirSync(old);
      writeFileSync(join(old, "MEMORY.md"), "# old\n");
      defaultDirectory = old;
      await service.create({ name: "DevOps" });
      expect(snapshot(old)).toEqual({ "/MEMORY.md": "# old\n" });
      expect((await service.list())[0]).toMatchObject({ id: "default", directory: old });
    });

    it("leaves the icon unset, or records a skip, as asked", async () => {
      const unset = await service.create({ name: "One" });
      const skipped = await service.create({ name: "Two", icon: null });
      expect(readFileSync(join(unset.directory, ".alp/memory/MEMORY.md"), "utf8")).not.toContain(
        "Icon",
      );
      expect(readFileSync(join(skipped.directory, ".alp/memory/MEMORY.md"), "utf8")).toContain(
        "- Icon: none",
      );
    });

    it("gives every Bot its own id and directory, even for the same name or a removed Bot", async () => {
      const a = await service.create({ name: "Đỗ Việt" });
      const b = await service.create({ name: "Đỗ Việt" });
      expect([a.id, b.id]).toEqual(["do-viet", "do-viet-2"]);
      await service.remove(a.id, "client:test");
      const c = await service.create({ name: "Đỗ Việt" });
      // The removed Bot's directory is still there, so its name is not reused.
      expect(c.id).toBe("do-viet-3");
      expect(existsSync(a.directory)).toBe(true);
      expect((await service.create({ name: "default" })).id).toBe("default-2");
      expect((await service.create({ name: "🙂🙂" })).id).toBe("bot");
    });

    it("realpaths the projects and drops duplicates", async () => {
      const bot = await service.create({ name: "P", projects: [project, `${project}/`, project] });
      expect(bot.projects).toEqual([project]);
    });

    it.each([
      ["an empty name", { name: "   " }, /needs a name/],
      ["a name that is only quotes", { name: '""' }, /needs a name/],
      ["a name with a control character", { name: "a\u0007b" }, /not allowed/],
      ["a name with angle brackets", { name: "<b>" }, /not allowed/],
      ["a name that is too long", { name: "x".repeat(33) }, /at most 32/],
      ["an icon that is text", { name: "A", icon: "ab" }, /exactly one emoji/],
      ["two emoji", { name: "A", icon: "🚀🚀" }, /exactly one emoji/],
      ["an empty icon", { name: "A", icon: "" }, /exactly one emoji/],
      ["a model without a provider", { name: "A", model: "sonnet" }, /needs a provider/],
      ["a provider that is not an id", { name: "A", provider: "a b" }, /provider id/],
      ["a specialty that is too long", { name: "A", specialty: "x".repeat(501) }, /at most 500/],
      [
        "a project that does not exist",
        { name: "A", projects: ["/nope/missing"] },
        /not a directory/,
      ],
      ["a relative project", { name: "A", projects: ["demo"] }, /absolute/],
      ["the filesystem root", { name: "A", projects: ["/"] }, /below your home/],
    ])("rejects %s and creates nothing", async (_label, input, message) => {
      await expect(service.create(input as never)).rejects.toThrow(message);
      await expect(service.create(input as never)).rejects.toBeInstanceOf(BotRequestError);
      expect(existsSync(join(home, "alp-bots"))).toBe(false);
      expect(existsSync(join(alpHome, "bots"))).toBe(false);
    });

    it("rejects the home directory and a project path that is a file", async () => {
      await expect(service.create({ name: "A", projects: [home] })).rejects.toThrow(
        /below your home/,
      );
      const file = join(project, "file.txt");
      writeFileSync(file, "x");
      await expect(service.create({ name: "A", projects: [file] })).rejects.toThrow(
        /not a directory/,
      );
    });

    it("rejects a broken registry file and leaves it exactly as it was", async () => {
      mkdirSync(join(alpHome, "bots"));
      writeFileSync(join(alpHome, "bots", "bots.json"), "{ nope");
      await expect(service.create({ name: "A" })).rejects.toThrow(/will not overwrite/);
      await expect(service.list()).rejects.toThrow(/cannot be read/);
      expect(readFileSync(join(alpHome, "bots", "bots.json"), "utf8")).toBe("{ nope");
      expect(existsSync(join(home, "alp-bots"))).toBe(false);
    });

    it("removes the new directory when saving the registry fails", async () => {
      const failing = build();
      vi.spyOn(BotRegistry.prototype, "mutate").mockRejectedValueOnce(new Error("disk full"));
      await expect(failing.create({ name: "A" })).rejects.toThrow("disk full");
      expect(readdirSync(join(home, "alp-bots"))).toEqual([]);
      vi.restoreAllMocks();
    });
  });

  describe("update", () => {
    it("changes the name and icon in the Bot's memory and keeps every other line", async () => {
      const bot = await service.create({ name: "Old", icon: "🚀" });
      const memoryPath = join(bot.directory, ".alp", "memory", "MEMORY.md");
      writeFileSync(memoryPath, `${readFileSync(memoryPath, "utf8")}- [notes](notes.md): kept\n`);
      const updated = await service.update({ id: bot.id, name: "New", icon: "🦊" });
      expect(updated).toMatchObject({ id: bot.id, name: "New", icon: "🦊" });
      const memory = readFileSync(memoryPath, "utf8");
      expect(memory).toContain("- Name: New");
      expect(memory).toContain("- Icon: 🦊");
      expect(memory).not.toContain("Old");
      expect(memory).toContain("- [notes](notes.md): kept");
      // The id and directory do not follow the name.
      expect(updated.directory).toBe(bot.directory);
    });

    it("clears the icon with null and keeps the Bot's other fields", async () => {
      const bot = await service.create({ name: "A", icon: "🚀", specialty: "s" });
      const updated = await service.update({ id: bot.id, icon: null });
      expect(updated).toMatchObject({ icon: null, specialty: "s" });
    });

    it("drops the model when the provider changes or is cleared, and keeps a model that comes with it", async () => {
      const bot = await service.create({ name: "A", provider: "claude", model: "sonnet" });
      expect(await service.update({ id: bot.id, provider: "codex" })).toMatchObject({
        provider: "codex",
        model: null,
      });
      expect(await service.update({ id: bot.id, provider: "claude", model: "opus" })).toMatchObject(
        {
          provider: "claude",
          model: "opus",
        },
      );
      expect(await service.update({ id: bot.id, provider: null })).toMatchObject({
        provider: null,
        model: null,
      });
      await expect(service.update({ id: bot.id, model: "x" })).rejects.toThrow(/needs a provider/);
    });

    it("saves a thinking level with the model, drops it with a new model, and needs a model", async () => {
      const bot = await service.create({
        name: "A",
        provider: "claude",
        model: "opus",
        thinkingOptionId: "high",
      });
      expect(bot.thinkingOptionId).toBe("high");
      expect(await service.update({ id: bot.id, model: "sonnet" })).toMatchObject({
        model: "sonnet",
        thinkingOptionId: null,
      });
      expect(
        await service.update({ id: bot.id, model: "opus", thinkingOptionId: "low" }),
      ).toMatchObject({ model: "opus", thinkingOptionId: "low" });
      expect(await service.update({ id: bot.id, specialty: "s" })).toMatchObject({
        thinkingOptionId: "low",
      });
      expect(await service.update({ id: bot.id, thinkingOptionId: null })).toMatchObject({
        thinkingOptionId: null,
      });
      await expect(
        service.create({ name: "B", provider: "claude", thinkingOptionId: "high" }),
      ).rejects.toThrow(/needs a model/);
      await expect(
        service.update({ id: bot.id, provider: null, thinkingOptionId: "high" }),
      ).rejects.toThrow(/needs a (model|provider)/);
    });

    it("takes what the app sends after a level change on an unset Bot, and refuses a level with no model", async () => {
      const bot = await service.create({ name: "Unset", provider: "mock" });
      // The app sends the model the agent runs together with the level.
      expect(
        await service.update({
          id: bot.id,
          provider: "mock",
          model: "five-minute-stream",
          thinkingOptionId: "medium",
        }),
      ).toMatchObject({ model: "five-minute-stream", thinkingOptionId: "medium" });
      // Back to the default model: the level goes with it, in one request.
      expect(
        await service.update({
          id: bot.id,
          provider: "mock",
          model: null,
          thinkingOptionId: null,
        }),
      ).toMatchObject({ model: null, thinkingOptionId: null });
      // What the app no longer sends: a level on a Bot that has no model.
      await expect(
        service.update({ id: bot.id, provider: "mock", model: null, thinkingOptionId: "low" }),
      ).rejects.toThrow(/needs a model/);
    });

    it("lists the default Bot's saved model and level after a restart, and the new Bot a restart", async () => {
      await service.update({
        id: "default",
        provider: "claude",
        model: "opus",
        thinkingOptionId: "high",
      });
      const again = build();
      expect((await again.list())[0]).toMatchObject({
        id: "default",
        provider: "claude",
        model: "opus",
        thinkingOptionId: "high",
      });
    });

    it("renames the default Bot in its old memory file and leaves bots.json alone", async () => {
      const old = join(home, "alp-bot");
      mkdirSync(join(old, ".alp", "memory"), { recursive: true });
      const memoryPath = join(old, ".alp", "memory", "MEMORY.md");
      writeFileSync(memoryPath, "# Bot memory\n\n- Name: Mia\n- Icon: 🦊\n\n## Topics\n\n- t\n");
      defaultDirectory = old;
      await service.update({ id: "default", name: "Nova" });
      expect(readFileSync(memoryPath, "utf8")).toBe(
        "# Bot memory\n\n- Name: Nova\n- Icon: 🦊\n\n## Topics\n\n- t\n",
      );
      expect(existsSync(join(alpHome, "bots", "bots.json"))).toBe(false);
    });

    it("renames a default Bot that still keeps its memory in the root file, in that file", async () => {
      const old = join(home, "alp-bot");
      mkdirSync(old);
      writeFileSync(join(old, "MEMORY.md"), "# Bot memory\n\n- Name: Old\n\n## About you\n- tea\n");
      defaultDirectory = old;
      await service.update({ id: "default", name: "Nova" });
      expect(readFileSync(join(old, "MEMORY.md"), "utf8")).toBe(
        "# Bot memory\n\n- Name: Nova\n\n## About you\n- tea\n",
      );
      expect(existsSync(join(old, ".alp"))).toBe(false);
      expect(await service.list()).toMatchObject([{ name: "Nova" }]);
    });

    it("changes neither the name nor the profile when saving the profile fails", async () => {
      const bot = await service.create({ name: "Keep", specialty: "a" });
      vi.spyOn(BotRegistry.prototype, "mutate").mockRejectedValueOnce(new Error("disk full"));
      await expect(service.update({ id: bot.id, name: "Changed", specialty: "b" })).rejects.toThrow(
        "disk full",
      );
      vi.restoreAllMocks();
      expect(await service.list()).toMatchObject([{}, { name: "Keep", specialty: "a" }]);
    });

    it("says so when the old name cannot be restored either", async () => {
      const bot = await service.create({ name: "Keep" });
      vi.spyOn(BotRegistry.prototype, "mutate").mockRejectedValueOnce(new Error("disk full"));
      const identity = await import("./identity.js");
      const write = vi.spyOn(identity, "writeBotIdentity");
      write.mockResolvedValueOnce(undefined);
      write.mockRejectedValueOnce(new Error("read only"));
      const attempt = service.update({ id: bot.id, name: "Changed", specialty: "b" });
      await expect(attempt).rejects.toThrow(/could not be restored.*name was changed/);
      vi.restoreAllMocks();
    });

    it("saves the default Bot's profile fields in bots.json on its first change", async () => {
      const updated = await service.update({ id: "default", specialty: "Everything" });
      expect(updated).toMatchObject({ id: "default", specialty: "Everything" });
      expect(existsSync(join(alpHome, "bots", "bots.json"))).toBe(true);
    });

    it.each([
      ["an unknown id", { id: "ghost", name: "x" }, /No Bot with id "ghost"/],
      ["no change at all", { id: "default" }, /Nothing to change/],
      ["an empty name", { id: "default", name: " " }, /needs a name/],
      ["a bad icon", { id: "default", icon: "ab" }, /exactly one emoji/],
      ["a missing project", { id: "default", projects: ["/nope/x"] }, /not a directory/],
    ])("rejects %s", async (_label, input, message) => {
      await expect(service.update(input as never)).rejects.toThrow(message);
      expect(existsSync(join(alpHome, "bots", "bots.json"))).toBe(false);
    });
  });

  describe("remove", () => {
    it("revokes and archives a second time, after the profile is gone", async () => {
      const bot = await service.create({ name: "DevOps" });
      await service.remove(bot.id, "client:app");
      expect(archiveBotAgents).toHaveBeenCalledTimes(2);
      expect(revokeBotGrants).toHaveBeenCalledTimes(2);
    });

    it("cancels the Bot's unfinished tasks before the profile goes, and again after", async () => {
      const bot = await service.create({ name: "DevOps" });
      const seen: string[][] = [];
      const record = async () => {
        seen.push(idsOf(await service.list()));
      };
      cancelBotTasks.mockImplementation(record);
      await service.remove(bot.id, "client:app");
      expect(cancelBotTasks).toHaveBeenCalledTimes(2);
      expect(cancelBotTasks).toHaveBeenCalledWith("devops");
      expect(seen[0]).toContain("devops");
      expect(seen[1]).not.toContain("devops");
    });

    it("keeps the Bot, and reports the failure, when its tasks cannot be cancelled", async () => {
      const bot = await service.create({ name: "DevOps" });
      cancelBotTasks.mockRejectedValueOnce(new Error("tasks file broken"));
      await expect(service.remove(bot.id, "client:app")).rejects.toThrow("tasks file broken");
      expect(idsOf(await service.list())).toContain("devops");
      // The request can be repeated and then finishes.
      await service.remove(bot.id, "client:app");
      expect(idsOf(await service.list())).not.toContain("devops");
    });

    it("keeps the Bot's tasks when the removal fails before the profile is gone", async () => {
      const bot = await service.create({ name: "DevOps" });
      archiveBotAgents.mockRejectedValueOnce(new Error("agent busy"));
      await expect(service.remove(bot.id, "client:app")).rejects.toThrow("agent busy");
      expect(cancelBotTasks).not.toHaveBeenCalled();
    });

    it("still reports success when cancelling the tasks fails in the second pass", async () => {
      const bot = await service.create({ name: "DevOps" });
      cancelBotTasks.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("broken"));
      await service.remove(bot.id, "client:app");
      expect(archiveBotAgents).toHaveBeenCalledTimes(2);
      expect(revokeBotGrants).toHaveBeenCalledTimes(2);
    });

    it("archives the agents, revokes the grants and drops the profile, keeping the directory and memory", async () => {
      const bot = await service.create({ name: "DevOps", icon: "🚀" });
      await service.remove(bot.id, "client:app");
      expect(archiveBotAgents).toHaveBeenCalledWith("devops");
      expect(revokeBotGrants).toHaveBeenCalledWith("devops", "client:app");
      expect(archiveBotAgents.mock.invocationCallOrder[0]).toBeLessThan(
        revokeBotGrants.mock.invocationCallOrder[0] ?? 0,
      );
      expect(idsOf(await build().list())).toEqual(["default"]);
      expect(readFileSync(join(bot.directory, ".alp/memory/MEMORY.md"), "utf8")).toContain(
        "DevOps",
      );
    });

    it("still reports success when the cleanup after the profile is gone fails", async () => {
      const bot = await service.create({ name: "DevOps" });
      archiveBotAgents.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("busy"));
      await service.remove(bot.id, "client:app");
      expect(idsOf(await service.list())).toEqual(["default"]);
    });

    it("never removes the default Bot and says so", async () => {
      await expect(service.remove("default", "client:app")).rejects.toThrow(/default Bot cannot/);
      expect(archiveBotAgents).not.toHaveBeenCalled();
      expect(revokeBotGrants).not.toHaveBeenCalled();
    });

    it("rejects an unknown id without touching agents or grants", async () => {
      await expect(service.remove("ghost", "client:app")).rejects.toThrow(/No Bot with id "ghost"/);
      expect(archiveBotAgents).not.toHaveBeenCalled();
    });

    it("keeps the Bot when archiving fails, so the removal can be repeated", async () => {
      const bot = await service.create({ name: "DevOps" });
      archiveBotAgents.mockRejectedValueOnce(new Error("agent busy"));
      await expect(service.remove(bot.id, "client:app")).rejects.toThrow("agent busy");
      expect(idsOf(await service.list())).toEqual(["default", "devops"]);
      await service.remove(bot.id, "client:app");
      expect(idsOf(await service.list())).toEqual(["default"]);
    });
  });
});

describe("slugForBotName", () => {
  it("makes a short ascii slug and falls back to bot", () => {
    expect(slugForBotName("Trợ lý Đầu Tư")).toBe("tro-ly-dau-tu");
    expect(slugForBotName("  A--B  ")).toBe("a-b");
    expect(slugForBotName("🙂")).toBe("bot");
    expect(slugForBotName("x".repeat(40))).toHaveLength(32);
  });
});
