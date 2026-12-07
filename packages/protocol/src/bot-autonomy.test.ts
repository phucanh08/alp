import { describe, expect, it } from "vitest";

import { BOT_AUTONOMY_ALLOWED_ACTIONS, BOT_AUTONOMY_EXCLUDED_ACTIONS } from "./bot-autonomy.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

describe("bot autonomy messages", () => {
  it("parses the three requests with dotted names and optional fields", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.autonomy.grants.list.request",
        requestId: "1",
      }),
    ).toMatchObject({ type: "bot.autonomy.grants.list.request" });
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.autonomy.grant.create.request",
        requestId: "2",
        serverId: "srv",
        directory: "/work/demo",
      }),
    ).toMatchObject({ directory: "/work/demo" });
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "bot.autonomy.grant.create.request",
        requestId: "2",
        serverId: "srv",
      }).success,
    ).toBe(false);
    expect(
      SessionInboundMessageSchema.parse({
        type: "bot.autonomy.grant.revoke.request",
        requestId: "3",
        grantId: "bag_1",
      }),
    ).toMatchObject({ grantId: "bag_1" });
  });

  it("parses the responses", () => {
    const grant = {
      id: "bag_1",
      botId: "default",
      serverId: "srv",
      directory: "/work/demo",
      createdAt: "2026-12-06T10:00:00.000Z",
      expiresAt: null,
      createdBy: "client:app",
    };
    for (const message of [
      {
        type: "bot.autonomy.grants.list.response",
        payload: { requestId: "1", grants: [grant], error: null },
      },
      {
        type: "bot.autonomy.grant.create.response",
        payload: { requestId: "2", grant, error: null },
      },
      {
        type: "bot.autonomy.grant.revoke.response",
        payload: { requestId: "3", revoked: true, error: null },
      },
    ]) {
      expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(true);
    }
  });

  it("never lists push, deploy, delete or spend among the allowed actions", () => {
    expect([...BOT_AUTONOMY_ALLOWED_ACTIONS]).toEqual([
      "create_workspace",
      "create_agent",
      "send_agent_prompt",
      "respond_to_permission",
    ]);
    expect([...BOT_AUTONOMY_EXCLUDED_ACTIONS]).toEqual(["push", "deploy", "delete", "spend"]);
  });
});
