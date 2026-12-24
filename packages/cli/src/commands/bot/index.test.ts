import { describe, expect, it, vi } from "vitest";
import type { Command } from "commander";

const client = vi.hoisted(() => ({
  supportsBotAutonomy: vi.fn(() => true),
  listBotAutonomyGrants: vi.fn(),
  revokeBotAutonomyGrant: vi.fn(),
  supportsBots: vi.fn(() => true),
  listBots: vi.fn(),
  createBot: vi.fn(),
  updateBot: vi.fn(),
  deleteBot: vi.fn(),
  close: vi.fn(async () => {}),
}));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: vi.fn(async () => client) }));

import {
  createBotCommand,
  runBotAddCommand,
  runBotEditCommand,
  runBotListCommand,
  runBotRemoveCommand,
  runListCommand,
  runRevokeCommand,
} from "./index.js";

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

const profile = {
  id: "default",
  name: "Mia",
  icon: "🦊",
  specialty: "",
  provider: null,
  model: null,
  projects: [],
  directory: "/home/u/alp-bot",
};

describe("alp bot", () => {
  it("has ls, add, edit and rm next to autonomy and task", () => {
    expect(
      createBotCommand()
        .commands.map((c) => c.name())
        .sort(),
    ).toEqual(["add", "autonomy", "edit", "ls", "rm", "task"]);
  });

  it("lists each Bot with its name, icon, provider and directory", async () => {
    client.listBots.mockResolvedValue([
      profile,
      {
        ...profile,
        id: "devops",
        name: null,
        icon: null,
        specialty: "deploys",
        provider: "claude",
        model: "sonnet",
        projects: ["/a", "/b"],
        directory: "/home/u/alp-bots/devops",
      },
    ]);
    const result = await runBotListCommand(options, command);
    expect(result.data).toEqual([
      {
        id: "default",
        name: "Mia",
        icon: "🦊",
        specialty: "-",
        provider: "-",
        projects: "0",
        directory: "/home/u/alp-bot",
      },
      {
        id: "devops",
        name: "-",
        icon: "-",
        specialty: "deploys",
        provider: "claude/sonnet",
        projects: "2",
        directory: "/home/u/alp-bots/devops",
      },
    ]);
  });

  it("adds a Bot from the flags and passes only what was given", async () => {
    client.createBot.mockResolvedValue({ ...profile, id: "devops" });
    await runBotAddCommand(
      { ...options, name: "DevOps", icon: "🚀", project: ["/a"] } as never,
      command,
    );
    expect(client.createBot).toHaveBeenCalledWith({
      name: "DevOps",
      icon: "🚀",
      specialty: undefined,
      provider: undefined,
      model: undefined,
      projects: ["/a"],
    });
  });

  it("edits with none clearing the icon, provider and model, and leaves untouched fields out", async () => {
    client.updateBot.mockResolvedValue(profile);
    await runBotEditCommand(
      "devops",
      { ...options, icon: "none", provider: "NONE", name: "Ops" } as never,
      command,
    );
    expect(client.updateBot).toHaveBeenLastCalledWith({
      id: "devops",
      name: "Ops",
      icon: null,
      specialty: undefined,
      provider: null,
      model: undefined,
      projects: undefined,
    });
    await runBotEditCommand(
      "devops",
      { ...options, clearProjects: true, project: [] } as never,
      command,
    );
    expect(client.updateBot).toHaveBeenLastCalledWith(expect.objectContaining({ projects: [] }));
    await runBotEditCommand("devops", { ...options, project: ["/x"] } as never, command);
    expect(client.updateBot).toHaveBeenLastCalledWith(
      expect.objectContaining({ projects: ["/x"] }),
    );
  });

  it("removes a Bot and passes the daemon's refusal through", async () => {
    client.deleteBot.mockResolvedValueOnce(undefined);
    const ok = await runBotRemoveCommand("devops", options, command);
    expect(ok.data).toEqual({ id: "devops", status: "removed" });
    client.deleteBot.mockRejectedValueOnce(new Error("The default Bot cannot be removed"));
    await expect(runBotRemoveCommand("default", options, command)).rejects.toEqual({
      code: "BOT_REQUEST_FAILED",
      message: "The default Bot cannot be removed",
    });
  });

  it("refuses a daemon that cannot keep several Bots", async () => {
    client.supportsBots.mockReturnValueOnce(false);
    await expect(runBotListCommand(options, command)).rejects.toMatchObject({
      code: "BOTS_UNSUPPORTED",
    });
  });
});
