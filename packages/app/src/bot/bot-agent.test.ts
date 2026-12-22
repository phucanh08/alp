import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  BOT_METADATA_KEY,
  botIdOfAgent,
  buildBotMetadata,
  buildSpecialistMetadata,
  findBotAgent,
  hasBotMetadata,
  isBotAgent,
} from "./bot-agent";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return { id, createdAt: new Date(2026, 0, 1), ...overrides } as Agent;
}

describe("findBotAgent", () => {
  it("returns null when no agent carries the bot metadata", () => {
    expect(findBotAgent([agent("a"), agent("b", { metadata: { other: "x" } })])).toBeNull();
  });

  it("finds the agent created with the bot metadata", () => {
    const bot = agent("bot", { metadata: buildBotMetadata() });
    expect(findBotAgent([agent("a"), bot])?.id).toBe("bot");
    expect(Object.keys(buildBotMetadata())).toEqual([BOT_METADATA_KEY]);
  });

  it("ignores an archived bot so first use starts again", () => {
    const archived = agent("old", { metadata: buildBotMetadata(), archivedAt: new Date() });
    expect(findBotAgent([archived])).toBeNull();
  });

  it("does not take another Bot's agent for the default Bot", () => {
    const specialist = agent("specialist", { metadata: buildSpecialistMetadata("devops") });
    expect(findBotAgent([specialist])).toBeNull();
    expect(findBotAgent([specialist], "devops")?.id).toBe("specialist");
    // Still a Bot, so Needs you and Working treat it as one.
    expect(hasBotMetadata(specialist)).toBe(true);
    expect(isBotAgent(specialist)).toBe(true);
  });

  it("finds each Bot's own agent among several", () => {
    const agents = [
      agent("first", { metadata: buildBotMetadata("project") }),
      agent("devops", { metadata: buildSpecialistMetadata("devops") }),
      agent("cafe", { metadata: buildSpecialistMetadata("cafe") }),
    ];
    expect(findBotAgent(agents)?.id).toBe("first");
    expect(findBotAgent(agents, "devops")?.id).toBe("devops");
    expect(findBotAgent(agents, "cafe")?.id).toBe("cafe");
    expect(findBotAgent(agents, "missing")).toBeNull();
  });

  it("keeps the oldest live bot when there are several", () => {
    const older = agent("older", { metadata: buildBotMetadata(), createdAt: new Date(2026, 0, 1) });
    const newer = agent("newer", { metadata: buildBotMetadata(), createdAt: new Date(2026, 5, 1) });
    expect(findBotAgent([newer, older])?.id).toBe("older");
  });
});

describe("botIdOfAgent", () => {
  it("names the default Bot whatever else its metadata carries", () => {
    expect(botIdOfAgent(agent("a", { metadata: buildBotMetadata() }))).toBe("default");
    expect(
      botIdOfAgent(
        agent("a", { metadata: { [BOT_METADATA_KEY]: "personal-assistant", "alp.bot-id": "x" } }),
      ),
    ).toBe("default");
  });

  it("reads a specialist's id and refuses a missing, malformed or default one", () => {
    expect(botIdOfAgent(agent("a", { metadata: buildSpecialistMetadata("devops") }))).toBe(
      "devops",
    );
    expect(botIdOfAgent(agent("a", { metadata: { [BOT_METADATA_KEY]: "specialist" } }))).toBeNull();
    expect(botIdOfAgent(agent("a", { metadata: buildSpecialistMetadata("../x") }))).toBeNull();
    expect(botIdOfAgent(agent("a", { metadata: buildSpecialistMetadata("default") }))).toBeNull();
    expect(botIdOfAgent(agent("a"))).toBeNull();
  });
});
