import { describe, expect, it, vi } from "vitest";
import type { Command } from "commander";

const client = vi.hoisted(() => ({
  supportsBotAutonomy: vi.fn(() => true),
  listBotAutonomyGrants: vi.fn(),
  revokeBotAutonomyGrant: vi.fn(),
  close: vi.fn(async () => {}),
}));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: vi.fn(async () => client) }));

import { createBotCommand, runListCommand, runRevokeCommand } from "./index.js";

const options = { daemonTarget: { kind: "local" } } as never;
const command = {} as Command;

describe("alp bot autonomy", () => {
  it("is a list and revoke surface only: the CLI cannot create a grant", () => {
    const autonomy = createBotCommand().commands.find((c) => c.name() === "autonomy")!;
    expect(autonomy.commands.map((c) => c.name()).sort()).toEqual(["ls", "revoke"]);
  });

  it("lists active grants with host, directory, since and expiry", async () => {
    client.listBotAutonomyGrants.mockResolvedValue([
      {
        id: "bag_1",
        botId: "default",
        serverId: "srv_a",
        directory: "/work/demo",
        createdAt: "2026-12-06T10:00:00.000Z",
        expiresAt: null,
        createdBy: "client:app",
      },
    ]);
    const result = await runListCommand(options, command);
    expect(result.data).toEqual([
      {
        id: "bag_1",
        server: "srv_a",
        directory: "/work/demo",
        since: "2026-12-06T10:00:00.000Z",
        expires: "never",
      },
    ]);
  });

  it("revokes a grant and reports an unknown one as an error", async () => {
    client.revokeBotAutonomyGrant.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const ok = await runRevokeCommand("bag_1", options, command);
    expect(ok.data).toEqual({ id: "bag_1", status: "revoked" });
    expect(client.revokeBotAutonomyGrant).toHaveBeenCalledWith("bag_1");
    await expect(runRevokeCommand("bag_x", options, command)).rejects.toMatchObject({
      code: "GRANT_NOT_FOUND",
    });
  });

  it("refuses a daemon without the capability", async () => {
    client.supportsBotAutonomy.mockReturnValueOnce(false);
    await expect(runListCommand(options, command)).rejects.toMatchObject({
      code: "BOT_AUTONOMY_UNSUPPORTED",
    });
    expect(client.listBotAutonomyGrants).toHaveBeenCalledTimes(1);
  });
});
