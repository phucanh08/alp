import { describe, expect, it } from "vitest";

import { BOT_ID_PATTERN, BotProfileSchema } from "./bots.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

describe("Bot profile messages", () => {
  it("parses the four requests, with every field but the name and id optional", () => {
    expect(
      SessionInboundMessageSchema.parse({ type: "bot.profiles.list.request", requestId: "1" }),
    ).toMatchObject({ type: "bot.profiles.list.request" });
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.profile.create.request",
        requestId: "2",
        name: "DevOps",
      }),
    ).toMatchObject({ name: "DevOps" });
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.profile.create.request",
        requestId: "2",
        name: "DevOps",
        icon: null,
        specialty: "deploys",
        provider: "claude",
        model: "sonnet",
        projects: ["/work/a"],
      }),
    ).toMatchObject({ icon: null, projects: ["/work/a"] });
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.profile.update.request",
        requestId: "3",
        id: "devops",
        icon: null,
      }),
    ).toMatchObject({ id: "devops", icon: null });
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.profile.delete.request",
        requestId: "4",
        id: "devops",
      }),
    ).toMatchObject({ id: "devops" });
  });

  it("rejects a create without a name and an update or delete without an id", () => {
    for (const message of [
      { type: "bot.profile.create.request", requestId: "1" },
      { type: "bot.profile.update.request", requestId: "1", name: "x" },
      { type: "bot.profile.delete.request", requestId: "1" },
    ]) {
      expect(SessionInboundMessageSchema.safeParse(message).success).toBe(false);
    }
  });

  it("parses the responses and uses the dotted request/response pairs", () => {
    const bot = {
      id: "default",
      name: "Mia",
      icon: "🦊",
      specialty: "",
      provider: null,
      model: null,
      projects: [],
      directory: "/home/u/alp-bot",
    };
    expect(BotProfileSchema.parse(bot)).toEqual(bot);
    for (const message of [
      { type: "bot.profiles.list.response", payload: { requestId: "1", bots: [bot], error: null } },
      { type: "bot.profile.create.response", payload: { requestId: "1", bot, error: null } },
      { type: "bot.profile.update.response", payload: { requestId: "1", bot: null, error: "x" } },
      {
        type: "bot.profile.delete.response",
        payload: { requestId: "1", deleted: true, error: null },
      },
    ]) {
      expect(SessionOutboundMessageSchema.parse(message)).toMatchObject({ type: message.type });
    }
  });

  it("advertises the capability as an optional server_info feature", () => {
    const base = {
      type: "status",
      payload: {
        status: "server_info",
        serverId: "srv",
        hostname: null,
        version: null,
      },
    };
    expect(SessionOutboundMessageSchema.safeParse(base).success).toBe(true);
    const withFlag = SessionOutboundMessageSchema.parse({
      ...base,
      payload: { ...base.payload, features: { bots: true } },
    });
    expect(withFlag).toMatchObject({ payload: { features: { bots: true } } });
  });

  it("pushes the whole list as bot.profiles.update to a client that subscribes, behind its own flag", () => {
    const bot = {
      id: "devops",
      name: "Ops",
      icon: null,
      specialty: "Deploys",
      provider: null,
      model: null,
      projects: [],
      directory: "/home/u/alp-bots/devops",
    };
    expect(
      SessionOutboundMessageSchema.parse({
        type: "bot.profiles.update",
        payload: { subscriptionId: "s1", bots: [bot], botsDirectory: "/home/u/alp-bots" },
      }),
    ).toMatchObject({ type: "bot.profiles.update", payload: { bots: [bot] } });
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "session.events.set_subscription.request",
        requestId: "r1",
        events: ["bot.profiles.update"],
      }).success,
    ).toBe(true);
    const base = {
      type: "status",
      payload: { status: "server_info", serverId: "srv", hostname: null, version: null },
    };
    // A daemon from before the push sends no flag; a client reads that as "not supported".
    const older = SessionOutboundMessageSchema.parse({
      ...base,
      payload: { ...base.payload, features: { bots: true, botTasks: true } },
    }) as { payload: { features?: { botProfilesUpdate?: boolean } } };
    expect(older.payload.features?.botProfilesUpdate).toBeUndefined();
    const newer = SessionOutboundMessageSchema.parse({
      ...base,
      payload: { ...base.payload, features: { bots: true, botProfilesUpdate: true } },
    }) as { payload: { features?: { botProfilesUpdate?: boolean } } };
    expect(newer.payload.features?.botProfilesUpdate).toBe(true);
  });

  it("accepts ids a directory name can hold and nothing else", () => {
    for (const id of ["default", "devops", "do-viet-2", "a"]) {
      expect(BOT_ID_PATTERN.test(id)).toBe(true);
    }
    for (const id of ["", "-a", "A", "a/b", "..", "a b", "a".repeat(41)]) {
      expect(BOT_ID_PATTERN.test(id)).toBe(false);
    }
  });
});
