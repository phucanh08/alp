import { describe, expect, it } from "vitest";
import { pickBotWorkspaceId } from "./use-bot-workspace";

function workspace(id: string, directory: string, createdAt: string | null) {
  return {
    id,
    workspaceDirectory: directory,
    createdAt: createdAt ? new Date(createdAt) : null,
    archivingAt: null,
  };
}

describe("pickBotWorkspaceId", () => {
  it("finds the workspace at the Bot's directory and not a project that shares the name", () => {
    expect(
      pickBotWorkspaceId(
        [
          workspace("project", "/Users/u/code/alp-bot", "2026-01-01T00:00:00Z"),
          workspace("bot", "/Users/u/alp-bot", "2026-02-01T00:00:00Z"),
        ],
        "/Users/u/alp-bot/",
      ),
    ).toBe("bot");
  });

  it("keeps the oldest of the workspaces an older daemon made on each /clear", () => {
    expect(
      pickBotWorkspaceId(
        [
          workspace("third", "/Users/u/alp-bot", "2026-03-03T00:00:00Z"),
          workspace("first", "/Users/u/alp-bot", "2026-03-01T00:00:00Z"),
          workspace("second", "/Users/u/alp-bot", "2026-03-02T00:00:00Z"),
        ],
        "/Users/u/alp-bot",
      ),
    ).toBe("first");
  });

  it("skips a workspace that is being archived and has none before the Bot's first agent", () => {
    expect(
      pickBotWorkspaceId(
        [{ ...workspace("leaving", "/Users/u/alp-bot", null), archivingAt: "2026-03-01" }],
        "/Users/u/alp-bot",
      ),
    ).toBeNull();
    expect(pickBotWorkspaceId([], "/Users/u/alp-bot")).toBeNull();
  });
});
