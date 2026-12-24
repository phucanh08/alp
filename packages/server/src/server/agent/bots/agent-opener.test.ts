import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ProviderSnapshotEntry } from "@alp/protocol/agent-types";
import {
  buildBotMetadata,
  buildBotSystemPrompt,
  buildSpecialistMetadata,
} from "@alp/protocol/bot-agent-launch";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { BotAgentGate } from "./agent-gate.js";
import {
  BotAgentOpener,
  BotRemovedWhileOpeningError,
  type BotAgentCreation,
  type BotAgentOpenerDependencies,
} from "./agent-opener.js";
import { readBotIdentity } from "./identity.js";
import type { BotRecord } from "./registry.js";

const logger = pino({ level: "silent" });

function entry(provider: string, overrides: Partial<ProviderSnapshotEntry> = {}) {
  return { provider, status: "ready", enabled: true, ...overrides } as ProviderSnapshotEntry;
}

class Harness {
  live = new Map<string, string>();
  created: BotAgentCreation[] = [];
  archived: string[] = [];
  records = new Map<string, BotRecord>();
  providers: ProviderSnapshotEntry[] = [entry("claude")];
  identities = new Map<
    string,
    { name: string | null; icon: string | null; iconDecided: boolean }
  >();

  deps(overrides: Partial<BotAgentOpenerDependencies> = {}): BotAgentOpenerDependencies {
    return {
      gate: new BotAgentGate(async (botId) => this.live.get(botId) ?? null),
      registry: { get: async (id) => this.records.get(id) ?? null },
      readIdentity: async (directory) =>
        this.identities.get(directory) ?? { name: "Pam", icon: "🤖", iconDecided: true },
      listProviders: async () => this.providers,
      findAgent: async (botId) => this.live.get(botId) ?? null,
      createAgent: async (creation) => {
        await Promise.resolve();
        this.created.push(creation);
        const agentId = `agent-${this.created.length}`;
        const id = String(
          (creation.metadata as Record<string, unknown>)["alp.bot-id"] ?? "default",
        );
        this.live.set(id, agentId);
        return { agentId };
      },
      archiveAgent: async (agentId) => {
        this.archived.push(agentId);
      },
      ensureDirectory: async () => undefined,
      logger,
      ...overrides,
    };
  }

  bot(record: Partial<BotRecord> & { id: string }): BotRecord {
    const full: BotRecord = {
      specialty: "",
      provider: null,
      model: null,
      projects: [],
      directory: `/bots/${record.id}`,
      ...record,
    };
    this.records.set(full.id, full);
    return full;
  }
}

describe("BotAgentOpener", () => {
  let h: Harness;
  beforeEach(() => {
    h = new Harness();
  });

  it("returns the agent the Bot already has and creates nothing", async () => {
    h.bot({ id: "devops" });
    h.live.set("devops", "agent-9");
    const opening = await new BotAgentOpener(h.deps()).open("devops");
    expect(opening).toEqual({ kind: "ready", agentId: "agent-9", created: false });
    expect(h.created).toEqual([]);
  });

  it("opens a specialist the way the app does: its directory, prompt, metadata, profile model", async () => {
    h.bot({
      id: "devops",
      specialty: "deploys",
      provider: "codex",
      model: "gpt-x",
      directory: "/bots/devops",
    });
    h.identities.set("/bots/devops", { name: "Dee", icon: null, iconDecided: false });
    h.providers = [entry("claude"), entry("codex", { models: [{ id: "gpt-x" } as never] })];
    const opening = await new BotAgentOpener(h.deps()).open("devops");
    expect(opening).toMatchObject({ kind: "ready", created: true });
    expect(h.created).toEqual([
      {
        provider: "codex",
        model: "gpt-x",
        cwd: "/bots/devops",
        systemPrompt: buildBotSystemPrompt("Dee", "/bots/devops", "project", {
          specialty: "deploys",
        }),
        metadata: buildSpecialistMetadata("devops"),
        stillWanted: expect.any(Function),
      },
    ]);
  });

  it("opens on the saved model and thinking level, and always in the Bot's own mode", async () => {
    // An earlier agent of this Bot may have run in Bypass; the new one never inherits that.
    h.bot({ id: "default", directory: "/home/u/alp-bot", provider: "claude", model: "opus" });
    h.records.set("default", { ...h.records.get("default")!, thinkingOptionId: "high" });
    h.providers = [
      entry("claude", {
        models: [{ id: "opus", thinkingOptions: [{ id: "low" }, { id: "high" }] } as never],
      }),
    ];
    await new BotAgentOpener(h.deps()).open("default");
    expect(h.created[0]).toMatchObject({
      provider: "claude",
      model: "opus",
      thinkingOptionId: "high",
      modeId: "acceptEdits",
    });
  });

  it("leaves out a saved thinking level the model no longer offers, and a profile without one", async () => {
    h.bot({ id: "devops", provider: "claude", model: "opus", directory: "/bots/devops" });
    h.records.set("devops", { ...h.records.get("devops")!, thinkingOptionId: "ultra" });
    h.providers = [
      entry("claude", { models: [{ id: "opus", thinkingOptions: [{ id: "low" }] } as never] }),
    ];
    await new BotAgentOpener(h.deps()).open("devops");
    expect(h.created[0]).not.toHaveProperty("thinkingOptionId");
    h.created = [];
    h.live.clear();
    h.records.set("devops", { ...h.records.get("devops")!, thinkingOptionId: undefined });
    await new BotAgentOpener(h.deps()).open("devops");
    expect(h.created[0]).not.toHaveProperty("thinkingOptionId");
  });

  it("opens the default Bot as a personal assistant with the project layout, and Claude's mode", async () => {
    h.bot({ id: "default", directory: "/home/u/alp-bot" });
    await new BotAgentOpener(h.deps()).open("default");
    expect(h.created).toEqual([
      {
        provider: "claude",
        cwd: "/home/u/alp-bot",
        modeId: "acceptEdits",
        systemPrompt: buildBotSystemPrompt("Pam", "/home/u/alp-bot", "project"),
        metadata: buildBotMetadata("project"),
        stillWanted: expect.any(Function),
      },
    ]);
  });

  it("picks the first ready provider when the profile names none", async () => {
    h.bot({ id: "devops" });
    h.providers = [entry("a", { status: "error" }), entry("b", { enabled: false }), entry("c")];
    await new BotAgentOpener(h.deps()).open("devops");
    expect(h.created[0]?.provider).toBe("c");
  });

  it("waits for a default Bot that has no name or no icon decision yet", async () => {
    h.bot({ id: "default", directory: "/home/u/alp-bot" });
    h.identities.set("/home/u/alp-bot", { name: null, icon: null, iconDecided: false });
    expect(await new BotAgentOpener(h.deps()).open("default")).toEqual({
      kind: "blocked",
      reason: "not_set_up",
    });
    h.identities.set("/home/u/alp-bot", { name: "Pam", icon: null, iconDecided: false });
    expect(await new BotAgentOpener(h.deps()).open("default")).toMatchObject({
      reason: "not_set_up",
    });
    expect(h.created).toEqual([]);
  });

  it("says why it cannot open and creates nothing", async () => {
    h.bot({ id: "devops" });
    h.providers = [entry("claude", { status: "error" }), entry("codex", { enabled: false })];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toEqual({
      kind: "blocked",
      reason: "no_ready_provider",
    });

    h.bot({ id: "devops", provider: "codex" });
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({
      reason: "provider_not_ready",
    });
    h.providers = [entry("codex", { status: "error", error: "Not signed in" })];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toEqual({
      kind: "blocked",
      reason: "provider_not_ready",
      detail: "Not signed in",
    });
    h.providers = [];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({
      reason: "provider_not_ready",
    });

    h.bot({ id: "devops", provider: "codex", model: "gone" });
    h.providers = [entry("codex", { models: [{ id: "gpt-x" } as never] })];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toEqual({
      kind: "blocked",
      reason: "model_not_found",
      detail: "gone",
    });
    expect(h.created).toEqual([]);
  });

  it("passes the creation a way to ask whether the Bot is still wanted, and a creation that took itself back is not an error", async () => {
    h.bot({ id: "devops" });
    let wanted: (() => Promise<boolean>) | null = null;
    const deps = h.deps();
    const opener = new BotAgentOpener({
      ...deps,
      createAgent: async (creation) => {
        wanted = creation.stillWanted;
        expect(await creation.stillWanted()).toBe(true);
        h.records.delete("devops");
        expect(await creation.stillWanted()).toBe(false);
        throw new BotRemovedWhileOpeningError("devops");
      },
    });
    expect(await opener.open("devops")).toEqual({ kind: "blocked", reason: "no_agent" });
    expect(wanted).not.toBeNull();
  });

  it("counts a provider that is still loading as opening, not as none ready", async () => {
    h.bot({ id: "devops" });
    h.providers = [entry("claude", { status: "loading" }), entry("codex", { status: "error" })];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({
      kind: "blocked",
      reason: "opening",
    });
    h.bot({ id: "devops", provider: "claude" });
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({ reason: "opening" });
    // Loading is over and nothing is ready: now it is a verdict.
    h.providers = [entry("claude", { status: "error" }), entry("codex", { status: "error" })];
    h.bot({ id: "devops" });
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({
      reason: "no_ready_provider",
    });
    expect(h.created).toEqual([]);
  });

  it("waits for a provider listed before the first ready one that is still loading", async () => {
    h.bot({ id: "devops" });
    h.providers = [entry("claude", { status: "loading" }), entry("codex")];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toEqual({
      kind: "blocked",
      reason: "opening",
      detail: "claude is loading",
    });
    h.providers = [entry("claude"), entry("codex")];
    await new BotAgentOpener(h.deps()).open("devops");
    expect(h.created[0]?.provider).toBe("claude");
  });

  it("archives the agent it made when the Bot was removed while it was being made", async () => {
    h.bot({ id: "devops" });
    const base = h.deps();
    const opener = new BotAgentOpener({
      ...base,
      createAgent: async (creation) => {
        const created = await base.createAgent(creation);
        h.records.delete("devops");
        return created;
      },
    });
    expect(await opener.open("devops")).toEqual({ kind: "blocked", reason: "no_agent" });
    expect(h.archived).toEqual(["agent-1"]);
  });

  it("does not block on a model it cannot check", async () => {
    h.bot({ id: "devops", provider: "codex", model: "gpt-x" });
    h.providers = [entry("codex")];
    expect(await new BotAgentOpener(h.deps()).open("devops")).toMatchObject({ kind: "ready" });
  });

  it("opens one agent when it is asked twice at once", async () => {
    h.bot({ id: "devops" });
    const opener = new BotAgentOpener(h.deps());
    const [first, second] = await Promise.all([opener.open("devops"), opener.open("devops")]);
    expect(h.created).toHaveLength(1);
    expect(first).toMatchObject({ kind: "ready", created: true });
    expect(second).toMatchObject({ kind: "ready", created: false });
    expect(second).toMatchObject({ agentId: (first as { agentId: string }).agentId });
  });

  it("finds an agent the app created while it was waiting for the lock", async () => {
    h.bot({ id: "devops" });
    const deps = h.deps();
    const app = deps.gate.guardCreate({ metadata: buildSpecialistMetadata("devops") }, async () => {
      await Promise.resolve();
      h.live.set("devops", "from-app");
    });
    const opening = new BotAgentOpener(deps).open("devops");
    await app;
    expect(await opening).toEqual({ kind: "ready", agentId: "from-app", created: false });
    expect(h.created).toEqual([]);
  });

  it("lets a failed create through to the caller, and a later one try again", async () => {
    h.bot({ id: "devops" });
    let fail = true;
    const base = h.deps();
    const opener = new BotAgentOpener({
      ...base,
      createAgent: async (creation) => {
        if (fail) throw new Error("provider exploded");
        return base.createAgent(creation);
      },
    });
    await expect(opener.open("devops")).rejects.toThrow("provider exploded");
    fail = false;
    expect(await opener.open("devops")).toMatchObject({ kind: "ready", created: true });
  });
});

describe("BotAgentOpener on an old default Bot", () => {
  let home: string;
  beforeEach(() => {
    home = createTempDirSync("alp-bot-opener-");
  });
  afterEach(() => removeTempDirSync(home));

  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (current: string) => {
      for (const name of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, name.name);
        if (name.isDirectory()) walk(full);
        else out[path.relative(dir, full)] = readFileSync(full, "utf8");
      }
    };
    walk(dir);
    return out;
  }

  it("leaves the files of the Bot as they are; moving old memory is the launch's job", async () => {
    const directory = path.join(home, "alp-bot");
    mkdirSync(path.join(directory, "projects"), { recursive: true });
    writeFileSync(path.join(directory, "MEMORY.md"), "- Name: Pam\n- Icon: 🤖\n\n- likes tea\n");
    writeFileSync(path.join(directory, "projects", "site.md"), "notes\n");
    const before = snapshot(directory);

    const h = new Harness();
    h.bot({ id: "default", directory });
    const opener = new BotAgentOpener({
      ...h.deps(),
      readIdentity: readBotIdentity,
      ensureDirectory: undefined,
    });
    expect(await opener.open("default")).toMatchObject({ kind: "ready", created: true });
    expect(snapshot(directory)).toEqual(before);
    expect(h.created[0]?.metadata).toEqual(buildBotMetadata("project"));
  });
});
