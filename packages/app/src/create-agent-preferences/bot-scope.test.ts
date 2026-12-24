import { describe, expect, it } from "vitest";
import { createAgentPreferencesService } from "./service";
import { botFormPreferences, sanitizeBotPreferences } from "./bot-scope";

describe("what a Bot's composer remembers", () => {
  it("keeps option values, starts Claude in the Bot's own mode, and forgets the rest", () => {
    expect(
      sanitizeBotPreferences({
        provider: "codex",
        providerPreferences: {
          claude: { model: "opus", mode: "bypassPermissions", thinkingByModel: { opus: "high" } },
          codex: { model: "gpt-x", mode: "full-access", options: { service_tier: "fast" } },
        },
        isolation: "worktree",
      }),
    ).toEqual({
      providerPreferences: {
        claude: { mode: "acceptEdits" },
        codex: { options: { service_tier: "fast" } },
      },
    });
  });

  it("never lets the mode picked for one message become the next one's", async () => {
    const backend = botFormPreferences("s1", "mode-bot");
    const after = await backend.update((current) => ({
      ...current,
      providerPreferences: {
        ...current.providerPreferences,
        claude: { mode: "bypassPermissions", model: "opus" },
      },
    }));
    expect(after.providerPreferences?.claude).toEqual({ mode: "acceptEdits" });
    expect((await backend.load()).providerPreferences?.claude).toEqual({ mode: "acceptEdits" });
  });

  it("keeps a fast-mode toggle for that Bot and no other", async () => {
    const one = botFormPreferences("s1", "fast-one");
    const two = botFormPreferences("s1", "fast-two");
    await one.update((current) => ({
      ...current,
      providerPreferences: {
        ...current.providerPreferences,
        codex: { options: { service_tier: "fast" } },
      },
    }));
    expect((await one.load()).providerPreferences?.codex).toEqual({
      options: { service_tier: "fast" },
    });
    expect((await two.load()).providerPreferences?.codex).toBeUndefined();
    expect(botFormPreferences("s1", "fast-one")).toBe(one);
    expect(botFormPreferences("s2", "fast-one")).not.toBe(one);
  });

  it("leaves the choices a new chat opens with alone, both ways", async () => {
    const before = await createAgentPreferencesService.load();
    const backend = botFormPreferences("s1", "apart");
    await backend.update({ provider: "codex" });
    expect(await createAgentPreferencesService.load()).toEqual(before);
    await createAgentPreferencesService.update({ provider: "claude" });
    expect((await backend.load()).provider).toBeUndefined();
    await createAgentPreferencesService.update(before);
  });
});
