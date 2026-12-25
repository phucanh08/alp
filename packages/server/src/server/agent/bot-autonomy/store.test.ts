import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotAutonomyStore } from "./store.js";

const logger = pino({ level: "silent" });

describe("BotAutonomyStore", () => {
  let home: string;
  let now: Date;
  let store: BotAutonomyStore;

  beforeEach(() => {
    home = createTempDirSync("bot-autonomy-store-", { cleanup: "manual" });
    now = new Date("2026-12-06T10:00:00.000Z");
    store = new BotAutonomyStore({ alpHome: home, logger, now: () => now });
  });
  afterEach(() => removeTempDirSync(home));

  it("creates a grant that a new store instance (daemon restart) still sees", async () => {
    const grant = await store.create({
      serverId: "srv_a",
      directory: "/work/demo",
      createdBy: "client:app",
    });
    const reopened = new BotAutonomyStore({ alpHome: home, logger, now: () => now });
    expect(await reopened.list()).toEqual([grant]);
  });

  it("keys grants by Bot id, so a new Bot agent after /clear keeps them", async () => {
    const grant = await store.create({ serverId: "s", directory: "/work/demo", createdBy: "c" });
    // /clear archives the Bot agent and creates another; the store never sees agent ids.
    expect(await store.list("default")).toEqual([grant]);
    expect(await store.list("other-bot")).toEqual([]);
  });

  it("revokes every grant of one Bot, leaves the others and records each in the audit log", async () => {
    await store.create({ botId: "devops", serverId: "s", directory: "/a", createdBy: "c" });
    await store.create({ botId: "devops", serverId: "s", directory: "/b", createdBy: "c" });
    const keep = await store.create({ serverId: "s", directory: "/c", createdBy: "c" });
    expect(await store.revokeAllForBot("devops", "client:app")).toBe(2);
    expect(await store.list("devops")).toEqual([]);
    expect(await store.list("default")).toEqual([keep]);
    expect(await store.revokeAllForBot("devops", "client:app")).toBe(0);
    const audit = readFileSync(join(home, "bot-autonomy", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(audit.filter((entry) => entry.event === "grant.revoked")).toHaveLength(2);
  });

  it("revokes on the next read and keeps history in the audit log", async () => {
    const grant = await store.create({
      serverId: "s",
      directory: "/work/demo",
      createdBy: "client:a",
    });
    expect(await store.revoke(grant.id, "client:b")).toEqual(grant);
    expect(await store.list()).toEqual([]);
    expect(await store.revoke(grant.id, "client:b")).toBeNull();
    const audit = readFileSync(join(home, "bot-autonomy", "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(audit.map((entry) => [entry.event, entry.initiator])).toEqual([
      ["grant.created", "client:a"],
      ["grant.revoked", "client:b"],
    ]);
    expect(audit[0].detail).toMatchObject({
      serverId: "s",
      directory: "/work/demo",
      expiresAt: null,
    });
  });

  it("keeps a stored grant on a root or a drive listed and revocable", async () => {
    // Older daemons stored these. The policy ignores them; the user must still see and revoke them.
    const root = await store.create({ serverId: "srv_a", directory: "/", createdBy: "c" });
    const drive = await store.create({ serverId: "srv_b", directory: "D:\\", createdBy: "c" });
    const reopened = new BotAutonomyStore({ alpHome: home, logger, now: () => now });
    expect(await reopened.list()).toEqual([root, drive]);
    expect(await reopened.revoke(drive.id, "client:app")).toEqual(drive);
    expect(await reopened.list()).toEqual([root]);
  });

  it("stops returning an expired grant", async () => {
    await store.create({
      serverId: "s",
      directory: "/work/demo",
      expiresInMs: 60_000,
      createdBy: "c",
    });
    expect(await store.list()).toHaveLength(1);
    now = new Date(now.getTime() + 60_001);
    expect(await store.list()).toEqual([]);
  });

  it("replaces a grant for the same host and directory instead of stacking", async () => {
    await store.create({ serverId: "s", directory: "/work/demo", createdBy: "c" });
    const second = await store.create({ serverId: "s", directory: "/work/demo", createdBy: "c" });
    expect(await store.list()).toEqual([second]);
  });

  it("does not create a grant it cannot audit", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(home, "bot-autonomy"), { recursive: true });
    // A directory where the audit file should be makes the append fail.
    mkdirSync(join(home, "bot-autonomy", "audit.jsonl"));
    await expect(
      store.create({ serverId: "s", directory: "/work/demo", createdBy: "c" }),
    ).rejects.toThrow();
    expect(await store.list()).toEqual([]);
  });

  it("treats an unreadable grants file as no grants", async () => {
    await store.create({ serverId: "s", directory: "/work/demo", createdBy: "c" });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(home, "bot-autonomy", "grants.json"), JSON.stringify({ version: 2 }));
    expect(await store.list()).toEqual([]);
  });
});
