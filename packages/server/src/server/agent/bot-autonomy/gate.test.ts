import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentPermissionRequest } from "../agent-sdk-types.js";
import { botIdOf } from "../bot-tool-policy.js";
import { BotAutonomyGate } from "./gate.js";
import type { AutonomyResolvers } from "./policy.js";
import { BotAutonomyStore } from "./store.js";

const logger = pino({ level: "silent" });
const LOCAL = "srv_local";
const BOT_METADATA = { "alp.bot": "personal-assistant" };

const resolvers: AutonomyResolvers = {
  localServerId: LOCAL,
  async workspace(_server, id) {
    return id === "ws1"
      ? { kind: "worktree", projectRootPath: "/work/demo", directory: "/wt/demo-1" }
      : null;
  },
  async agent() {
    return null;
  },
  async labelsOf() {
    return undefined;
  },
};

const request = (
  input: Record<string, unknown>,
  name = "mcp__paseo__create_agent",
): AgentPermissionRequest => ({
  id: "p1",
  provider: "claude",
  name,
  kind: "tool",
  input,
});

describe("BotAutonomyGate", () => {
  let home: string;
  let store: BotAutonomyStore;
  let gate: BotAutonomyGate;

  beforeEach(() => {
    home = createTempDirSync("bot-gate-", { cleanup: "manual" });
    store = new BotAutonomyStore({ alpHome: home, logger });
    gate = new BotAutonomyGate({ store, resolvers, logger });
  });
  afterEach(() => removeTempDirSync(home));

  const bot = (id = "bot-1") => ({ id, labels: {}, metadata: BOT_METADATA });
  const audit = () =>
    readFileSync(join(home, "bot-autonomy", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  it("approves in scope, audits the call with its initiator, and survives a new Bot agent", async () => {
    const grant = await store.create({
      serverId: LOCAL,
      directory: "/work/demo",
      createdBy: "client:app",
    });
    expect(await gate.evaluate(bot("bot-1"), request({ workspaceId: "ws1" }))).toEqual({
      approve: true,
    });
    // /clear: a different agent id, same Bot.
    expect(await gate.evaluate(bot("bot-2"), request({ workspaceId: "ws1" }))).toEqual({
      approve: true,
    });
    const approved = audit().filter((entry) => entry.event === "call.auto_approved");
    expect(approved.map((entry) => entry.initiator)).toEqual(["agent:bot-1", "agent:bot-2"]);
    expect(approved[0]).toMatchObject({ grantId: grant.id, detail: { action: "create_agent" } });
  });

  it("stops approving on the very next call after a revoke", async () => {
    const grant = await store.create({ serverId: LOCAL, directory: "/work/demo", createdBy: "c" });
    expect((await gate.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(true);
    await store.revoke(grant.id, "client:app");
    expect((await gate.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(false);
  });

  it("stops approving once the grant expires", async () => {
    let now = new Date("2026-12-06T10:00:00Z");
    const timed = new BotAutonomyStore({ alpHome: home, logger, now: () => now });
    const timedGate = new BotAutonomyGate({ store: timed, resolvers, logger });
    await timed.create({
      serverId: LOCAL,
      directory: "/work/demo",
      expiresInMs: 1000,
      createdBy: "c",
    });
    expect((await timedGate.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(true);
    now = new Date(now.getTime() + 1001);
    expect((await timedGate.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(false);
  });

  describe("Bot identity", () => {
    beforeEach(async () => {
      await store.create({ serverId: LOCAL, directory: "/work/demo", createdBy: "c" });
    });

    it("ignores an agent without the Bot marker", async () => {
      const plain = { id: "x", labels: {}, metadata: {} };
      expect((await gate.evaluate(plain, request({ workspaceId: "ws1" }))).approve).toBe(false);
      expect(
        (
          await gate.evaluate(
            { ...plain, metadata: { "alp.bot": "other" } },
            request({ workspaceId: "ws1" }),
          )
        ).approve,
      ).toBe(false);
    });

    it("ignores a Bot-tagged agent that another agent created (it has a parent label)", async () => {
      const forged = {
        id: "forged",
        labels: { "paseo.parent-agent-id": "worker-1" },
        metadata: BOT_METADATA,
      };
      expect((await gate.evaluate(forged, request({ workspaceId: "ws1" }))).approve).toBe(false);
    });

    it("treats a personal-assistant with a foreign alp.bot-id as the default Bot", async () => {
      const old = {
        id: "b1",
        labels: {},
        metadata: { ...BOT_METADATA, "alp.bot-id": "second" },
      };
      expect(botIdOf(old.metadata)).toBe("default");
      // The grant in beforeEach belongs to the default Bot, so this agent is covered by it.
      expect((await gate.evaluate(old, request({ workspaceId: "ws1" }))).approve).toBe(true);
    });

    it("approves a specialist only with a grant held under its own id", async () => {
      const specialist = (id: string) => ({
        id: `s-${id}`,
        labels: {},
        metadata: { "alp.bot": "specialist", "alp.bot-id": id },
      });
      // Only the default Bot has a grant so far.
      expect(
        (await gate.evaluate(specialist("devops"), request({ workspaceId: "ws1" }))).approve,
      ).toBe(false);
      await store.create({
        botId: "devops",
        serverId: LOCAL,
        directory: "/work/demo",
        createdBy: "c",
      });
      expect(
        (await gate.evaluate(specialist("devops"), request({ workspaceId: "ws1" }))).approve,
      ).toBe(true);
      // A grant of one specialist never covers another one, and the default Bot's does not either.
      expect(
        (await gate.evaluate(specialist("research"), request({ workspaceId: "ws1" }))).approve,
      ).toBe(false);
    });

    it("keeps two Bots' grants apart: each is judged on its own directories", async () => {
      await store.revoke((await store.list("default"))[0]!.id, "c");
      await store.create({
        botId: "devops",
        serverId: LOCAL,
        directory: "/work/other",
        createdBy: "c",
      });
      const devops = {
        id: "s-devops",
        labels: {},
        metadata: { "alp.bot": "specialist", "alp.bot-id": "devops" },
      };
      // ws1 belongs to /work/demo, which only the (now revoked) default grant covered.
      expect((await gate.evaluate(devops, request({ workspaceId: "ws1" }))).approve).toBe(false);
      expect((await gate.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(false);
    });

    it("never approves a specialist without a valid id", async () => {
      for (const metadata of [
        { "alp.bot": "specialist" },
        { "alp.bot": "specialist", "alp.bot-id": "default" },
        { "alp.bot": "specialist", "alp.bot-id": "Bad Id" },
      ]) {
        expect(
          (await gate.evaluate({ id: "x", labels: {}, metadata }, request({ workspaceId: "ws1" })))
            .approve,
        ).toBe(false);
      }
    });

    it("ignores a specialist that another agent created (it has a parent label)", async () => {
      await store.create({
        botId: "devops",
        serverId: LOCAL,
        directory: "/work/demo",
        createdBy: "c",
      });
      const forged = {
        id: "forged",
        labels: { "paseo.parent-agent-id": "worker-1" },
        metadata: { "alp.bot": "specialist", "alp.bot-id": "devops" },
      };
      expect((await gate.evaluate(forged, request({ workspaceId: "ws1" }))).approve).toBe(false);
    });
  });

  it("does not approve when the grant is revoked while the checks are running", async () => {
    const grant = await store.create({ serverId: LOCAL, directory: "/work/demo", createdBy: "c" });
    const slow = new BotAutonomyGate({
      store,
      resolvers: {
        ...resolvers,
        workspace: async (_server, id) => {
          await store.revoke(grant.id, "client:app");
          return id === "ws1"
            ? { kind: "worktree", projectRootPath: "/work/demo", directory: "/wt/demo-1" }
            : null;
        },
      },
      logger,
    });
    expect((await slow.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(false);
  });

  it("never approves a non-tool request or fails open on a resolver error", async () => {
    await store.create({ serverId: LOCAL, directory: "/work/demo", createdBy: "c" });
    expect(
      (await gate.evaluate(bot(), { ...request({ workspaceId: "ws1" }), kind: "plan" })).approve,
    ).toBe(false);
    const broken = new BotAutonomyGate({
      store,
      resolvers: { ...resolvers, workspace: async () => Promise.reject(new Error("host down")) },
      logger,
    });
    expect((await broken.evaluate(bot(), request({ workspaceId: "ws1" }))).approve).toBe(false);
  });

  it("records what it refused while a grant is active", async () => {
    await store.create({ serverId: LOCAL, directory: "/work/demo", createdBy: "c" });
    await gate.evaluate(bot(), request({ workspaceId: "ws1" }, "mcp__paseo__archive_agent"));
    expect(audit().at(-1)).toMatchObject({
      event: "call.prompted",
      detail: { reason: "archive_agent is not in the grant" },
    });
  });
});
