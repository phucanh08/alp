import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import type { SessionOutboundMessage } from "@alp/protocol/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotAutonomySession } from "./session.js";
import { BotAutonomyStore } from "./store.js";

describe("BotAutonomySession", () => {
  let home: string;
  let project: string;
  let sent: SessionOutboundMessage[];
  let session: BotAutonomySession;
  let store: BotAutonomyStore;

  beforeEach(() => {
    home = createTempDirSync("bot-session-", { cleanup: "manual" });
    project = createTempDirSync("bot-session-project-", { cleanup: "manual" });
    mkdirSync(join(project, "app"));
    sent = [];
    store = new BotAutonomyStore({ alpHome: home, logger: pino({ level: "silent" }) });
    session = new BotAutonomySession({
      host: { emit: (message) => sent.push(message) },
      store,
      localServerId: "srv_local",
      clientId: "app-1",
    });
  });
  afterEach(() => {
    removeTempDirSync(home);
    removeTempDirSync(project);
  });

  const create = (over: Record<string, unknown>) =>
    session.dispatch({
      type: "bot.autonomy.grant.create.request",
      requestId: "r",
      serverId: "srv_local",
      directory: project,
      ...over,
    } as never);

  it("creates a grant from a client, recording the client as the author", async () => {
    await create({ expiresInMs: 3_600_000 });
    const response = sent[0] as Extract<
      SessionOutboundMessage,
      { type: "bot.autonomy.grant.create.response" }
    >;
    expect(response.payload.error).toBeNull();
    expect(response.payload.grant).toMatchObject({
      directory: project,
      serverId: "srv_local",
      createdBy: "client:app-1",
    });
    expect(response.payload.grant?.expiresAt).not.toBeNull();
  });

  it("stores the real path so a symlinked directory cannot widen the grant", async () => {
    await create({ directory: join(project, "app", "..") });
    const response = sent[0] as Extract<
      SessionOutboundMessage,
      { type: "bot.autonomy.grant.create.response" }
    >;
    expect(response.payload.grant?.directory).toBe(project);
  });

  it.each([
    ["a missing directory", { directory: "/nonexistent-bot-dir-xyz" }],
    ["the home directory", { directory: homedir() }],
    ["the filesystem root", { directory: "/" }],
    ["a remote relative path", { serverId: "srv_remote", directory: "demo" }],
    ["a remote path with ..", { serverId: "srv_remote", directory: "/srv/demo/../etc" }],
    ["a remote root", { serverId: "srv_remote", directory: "/" }],
    ["a remote home directory", { serverId: "srv_remote", directory: "/home/u" }],
    ["a remote mac home", { serverId: "srv_remote", directory: "/Users/u" }],
  ])("rejects %s", async (_name, over) => {
    await create(over);
    const response = sent[0] as Extract<
      SessionOutboundMessage,
      { type: "bot.autonomy.grant.create.response" }
    >;
    expect(response.payload.grant).toBeNull();
    expect(response.payload.error).toBeTruthy();
    expect(await store.list()).toEqual([]);
  });

  it("lists and revokes", async () => {
    await create({});
    const grant = (
      sent[0] as Extract<SessionOutboundMessage, { type: "bot.autonomy.grant.create.response" }>
    ).payload.grant!;
    await session.dispatch({ type: "bot.autonomy.grants.list.request", requestId: "l" });
    expect(
      (sent[1] as Extract<SessionOutboundMessage, { type: "bot.autonomy.grants.list.response" }>)
        .payload.grants,
    ).toEqual([grant]);
    await session.dispatch({
      type: "bot.autonomy.grant.revoke.request",
      requestId: "x",
      grantId: grant.id,
    });
    expect(
      (sent[2] as Extract<SessionOutboundMessage, { type: "bot.autonomy.grant.revoke.response" }>)
        .payload.revoked,
    ).toBe(true);
    expect(await store.list()).toEqual([]);
  });

  it("refuses a grant for a Bot the daemon does not know", async () => {
    const known = new BotAutonomySession({
      host: { emit: (message) => sent.push(message) },
      store,
      bots: { has: async (botId) => botId === "default" || botId === "devops" },
      localServerId: "srv_local",
      clientId: "app-1",
    });
    const createFor = (botId?: string) =>
      known.dispatch({
        type: "bot.autonomy.grant.create.request",
        requestId: "r",
        serverId: "srv_local",
        directory: project,
        ...(botId ? { botId } : {}),
      } as never);
    await createFor("ghost");
    const refused = sent.at(-1) as Extract<
      SessionOutboundMessage,
      { type: "bot.autonomy.grant.create.response" }
    >;
    expect(refused.payload).toMatchObject({ grant: null, error: 'No Bot with id "ghost"' });
    expect(await store.list("ghost")).toEqual([]);
    await createFor("devops");
    await createFor();
    expect((await store.list("devops")).length).toBe(1);
    expect((await store.list("default")).length).toBe(1);
  });

  it("drops a grant that was created while its Bot was being removed", async () => {
    let alive = true;
    const racing = new BotAutonomySession({
      host: { emit: (message) => sent.push(message) },
      store,
      // The Bot is there for the first check and gone for the one after the grant is saved.
      bots: {
        has: async () => {
          const answer = alive;
          alive = false;
          return answer;
        },
      },
      localServerId: "srv_local",
      clientId: "app-1",
    });
    await racing.dispatch({
      type: "bot.autonomy.grant.create.request",
      requestId: "r",
      serverId: "srv_local",
      directory: project,
      botId: "devops",
    } as never);
    const response = sent.at(-1) as Extract<
      SessionOutboundMessage,
      { type: "bot.autonomy.grant.create.response" }
    >;
    expect(response.payload).toMatchObject({ grant: null, error: 'No Bot with id "devops"' });
    expect(await store.list("devops")).toEqual([]);
  });

  it("drops the grant when the second check of the Bot fails", async () => {
    let calls = 0;
    const flaky = new BotAutonomySession({
      host: { emit: (message) => sent.push(message) },
      store,
      bots: {
        has: async () => {
          calls += 1;
          if (calls === 2) throw new Error("registry unreadable");
          return true;
        },
      },
      localServerId: "srv_local",
      clientId: "app-1",
    });
    await flaky.dispatch({
      type: "bot.autonomy.grant.create.request",
      requestId: "r",
      serverId: "srv_local",
      directory: project,
      botId: "devops",
    } as never);
    expect((sent.at(-1) as { payload: { error: string | null } }).payload.error).toBe(
      "registry unreadable",
    );
    expect(await store.list("devops")).toEqual([]);
  });
});
