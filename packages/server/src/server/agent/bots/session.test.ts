import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import type { SessionOutboundMessage } from "@alp/protocol/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotRegistry } from "./registry.js";
import { BotProfilesSession } from "./session.js";
import { BotProfileService } from "./service.js";

const logger = pino({ level: "silent" });

describe("BotProfilesSession", () => {
  let alpHome: string;
  let home: string;
  let sent: SessionOutboundMessage[];
  let session: BotProfilesSession;
  let service: BotProfileService;

  beforeEach(() => {
    alpHome = createTempDirSync("bots-rpc-alp-", { cleanup: "manual" });
    home = createTempDirSync("bots-rpc-home-", { cleanup: "manual" });
    sent = [];
    service = new BotProfileService({
      registry: new BotRegistry({
        alpHome,
        homeDir: () => home,
        findDefaultDirectory: async () => null,
        logger,
      }),
      homeDir: () => home,
      removal: {
        archiveBotAgents: async () => {},
        revokeBotGrants: async () => {},
        cancelBotTasks: async () => {},
      },
      logger,
    });
    session = new BotProfilesSession({
      host: { emit: (message) => sent.push(message) },
      service,
      clientId: "app-1",
      logger,
    });
  });
  afterEach(() => {
    removeTempDirSync(alpHome);
    removeTempDirSync(home);
  });

  const send = (message: Record<string, unknown>) => session.dispatch(message as never);
  const last = <T extends SessionOutboundMessage["type"]>(_type: T) =>
    sent.at(-1) as Extract<SessionOutboundMessage, { type: T }>;

  it("answers create, list, update and delete with the matching response and the request id", async () => {
    await send({ type: "bot.profile.create.request", requestId: "c", name: "DevOps", icon: "🚀" });
    expect(last("bot.profile.create.response").payload).toMatchObject({
      requestId: "c",
      error: null,
      bot: { id: "devops", name: "DevOps", icon: "🚀" },
    });

    await send({ type: "bot.profiles.list.request", requestId: "l" });
    expect(last("bot.profiles.list.response").payload.bots.map((bot) => bot.id)).toEqual([
      "default",
      "devops",
    ]);

    await send({ type: "bot.profile.update.request", requestId: "u", id: "devops", name: "Ops" });
    expect(last("bot.profile.update.response").payload).toMatchObject({
      requestId: "u",
      bot: { name: "Ops" },
    });

    await send({ type: "bot.profile.delete.request", requestId: "d", id: "devops" });
    expect(last("bot.profile.delete.response").payload).toEqual({
      requestId: "d",
      deleted: true,
      error: null,
    });
  });

  it("pushes the whole list after a change made anywhere, only while observed", async () => {
    const pushes = () =>
      sent.filter(
        (message): message is Extract<SessionOutboundMessage, { type: "bot.profiles.update" }> =>
          message.type === "bot.profiles.update",
      );
    const until = async (count: number) => {
      for (let i = 0; i < 100 && pushes().length < count; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    // Another client, or the CLI, goes through its own session on the same daemon.
    const elsewhere = new BotProfilesSession({
      host: { emit: () => undefined },
      service,
      clientId: "cli",
      logger,
    });
    await elsewhere.dispatch({
      type: "bot.profile.create.request",
      requestId: "x",
      name: "A",
    } as never);
    expect(pushes()).toHaveLength(0);

    session.observe(true);
    await elsewhere.dispatch({
      type: "bot.profile.create.request",
      requestId: "c",
      name: "Ops",
    } as never);
    await until(1);
    expect(
      pushes()
        .at(-1)
        ?.payload.bots.map((bot) => bot.id),
    ).toEqual(["default", "a", "ops"]);
    expect(pushes().at(-1)?.payload.botsDirectory).toBeTruthy();

    await elsewhere.dispatch({
      type: "bot.profile.update.request",
      requestId: "u",
      id: "ops",
      specialty: "Deploys",
    } as never);
    await until(2);
    expect(
      pushes()
        .at(-1)
        ?.payload.bots.find((bot) => bot.id === "ops")?.specialty,
    ).toBe("Deploys");

    await elsewhere.dispatch({
      type: "bot.profile.delete.request",
      requestId: "d",
      id: "a",
    } as never);
    await until(3);
    expect(
      pushes()
        .at(-1)
        ?.payload.bots.map((bot) => bot.id),
    ).toEqual(["default", "ops"]);

    session.observe(false);
    await elsewhere.dispatch({
      type: "bot.profile.delete.request",
      requestId: "d2",
      id: "ops",
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pushes()).toHaveLength(3);
  });

  it("reports a bad request as an error on the response, never a throw", async () => {
    await send({ type: "bot.profile.create.request", requestId: "1", name: " " });
    expect(last("bot.profile.create.response").payload).toMatchObject({
      bot: null,
      error: expect.stringMatching(/needs a name/),
    });
    await send({ type: "bot.profile.update.request", requestId: "2", id: "ghost", name: "x" });
    expect(last("bot.profile.update.response").payload.error).toMatch(/No Bot with id/);
    await send({ type: "bot.profile.delete.request", requestId: "3", id: "default" });
    expect(last("bot.profile.delete.response").payload).toMatchObject({
      deleted: false,
      error: expect.stringMatching(/default Bot cannot/),
    });
  });

  it("returns the broken registry as an error and leaves the file alone", async () => {
    mkdirSync(join(alpHome, "bots"));
    writeFileSync(join(alpHome, "bots", "bots.json"), "garbage");
    await send({ type: "bot.profiles.list.request", requestId: "1" });
    expect(last("bot.profiles.list.response").payload).toMatchObject({
      bots: [],
      error: expect.stringMatching(/cannot be read/),
    });
    await send({ type: "bot.profile.create.request", requestId: "2", name: "A" });
    expect(last("bot.profile.create.response").payload.error).toMatch(/will not overwrite/);
  });

  it("ignores other messages and every request when there is no service", () => {
    expect(send({ type: "ping" })).toBeUndefined();
    const idle = new BotProfilesSession({
      host: { emit: () => {} },
      service: undefined,
      clientId: "x",
      logger,
    });
    expect(
      idle.dispatch({ type: "bot.profiles.list.request", requestId: "1" } as never),
    ).toBeUndefined();
  });
});
