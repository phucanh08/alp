import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BotProfile } from "@alp/protocol/bots";
import { useBotListStore } from "@/stores/bot-list-store";
import {
  catalogModelOf,
  choiceAfterLiveChange,
  choiceOfProfile,
  choiceToSave,
  initialValuesOf,
  saveBotChoice,
  sameChoice,
  type BotChoiceClient,
} from "./bot-choice";

function profile(overrides: Partial<BotProfile> = {}): BotProfile {
  return {
    id: "devops",
    name: "DevOps",
    icon: null,
    specialty: "",
    provider: null,
    model: null,
    projects: [],
    directory: "/b/devops",
    ...overrides,
  };
}

describe("the choice a Bot's profile holds", () => {
  it("reads a profile without a provider as no choice, and a profile from an older host as no level", () => {
    expect(choiceOfProfile(profile())).toBeNull();
    expect(choiceOfProfile(null)).toBeNull();
    expect(choiceOfProfile(profile({ provider: "claude", model: "opus" }))).toEqual({
      provider: "claude",
      model: "opus",
      thinkingOptionId: null,
    });
    expect(
      choiceOfProfile(profile({ provider: "claude", model: "opus", thinkingOptionId: "high" })),
    ).toEqual({ provider: "claude", model: "opus", thinkingOptionId: "high" });
  });

  it("compares by value", () => {
    const a = { provider: "claude", model: "opus", thinkingOptionId: "high" };
    expect(sameChoice(a, { ...a })).toBe(true);
    expect(sameChoice(a, { ...a, thinkingOptionId: null })).toBe(false);
    expect(sameChoice(null, null)).toBe(true);
    expect(sameChoice(a, null)).toBe(false);
  });

  it("opens the form on the saved choice and on nothing else: no mode", () => {
    expect(initialValuesOf(null)).toBeUndefined();
    expect(
      initialValuesOf({ provider: "claude", model: "opus", thinkingOptionId: "high" }),
    ).toEqual({ provider: "claude", model: "opus", thinkingOptionId: "high" });
  });
});

describe("a change made in the open chat", () => {
  const saved = { provider: "claude", model: "opus", thinkingOptionId: "high" };

  it("sets the model and drops the old model's level", () => {
    expect(
      choiceAfterLiveChange({ modelId: "sonnet" }, { agentProvider: "claude", saved }),
    ).toEqual({ provider: "claude", model: "sonnet", thinkingOptionId: null });
  });

  it("sets the level and keeps the model", () => {
    expect(
      choiceAfterLiveChange({ thinkingOptionId: "low" }, { agentProvider: "claude", saved }),
    ).toEqual({ provider: "claude", model: "opus", thinkingOptionId: "low" });
  });

  it("takes the provider default as no model, and the default level as none", () => {
    expect(choiceAfterLiveChange({ modelId: null }, { agentProvider: "claude", saved })).toEqual({
      provider: "claude",
      model: null,
      thinkingOptionId: null,
    });
    expect(
      choiceAfterLiveChange({ thinkingOptionId: "default" }, { agentProvider: "claude", saved }),
    ).toMatchObject({ thinkingOptionId: null });
  });

  it("starts from nothing for a Bot with no saved choice, and from the agent's provider", () => {
    expect(
      choiceAfterLiveChange({ modelId: "gpt-x" }, { agentProvider: "codex", saved: null }),
    ).toEqual({ provider: "codex", model: "gpt-x", thinkingOptionId: null });
  });

  it("does not carry another provider's model into the agent's, and never sends a level with no model", () => {
    // The daemon refuses "a thinking level needs a model"; nothing is sent.
    expect(
      choiceAfterLiveChange({ thinkingOptionId: "low" }, { agentProvider: "codex", saved }),
    ).toBeNull();
  });

  it("a Bot whose profile has no model takes the model the agent runs, so the level can be saved", () => {
    expect(
      choiceAfterLiveChange(
        { thinkingOptionId: "low" },
        { agentProvider: "mock", agentModel: "five-minute-stream", saved: null },
      ),
    ).toEqual({ provider: "mock", model: "five-minute-stream", thinkingOptionId: "low" });
    // A profile with a provider and no model is the same.
    expect(
      choiceAfterLiveChange(
        { thinkingOptionId: "high" },
        {
          agentProvider: "mock",
          agentModel: "five-minute-stream",
          saved: { provider: "mock", model: null, thinkingOptionId: null },
        },
      ),
    ).toEqual({ provider: "mock", model: "five-minute-stream", thinkingOptionId: "high" });
  });

  it("the saved model wins over the agent's", () => {
    expect(
      choiceAfterLiveChange(
        { thinkingOptionId: "low" },
        { agentProvider: "claude", agentModel: "other", saved },
      ),
    ).toMatchObject({ model: "opus" });
  });

  it("back to the default model drops the level, even when a level came with it", () => {
    expect(
      choiceAfterLiveChange(
        { modelId: null, thinkingOptionId: "low" },
        { agentProvider: "claude", agentModel: "opus", saved },
      ),
    ).toEqual({ provider: "claude", model: null, thinkingOptionId: null });
  });

  it("another provider whose agent has no known model saves the provider alone", () => {
    expect(
      choiceAfterLiveChange({ modelId: null }, { agentProvider: "codex", agentModel: null, saved }),
    ).toEqual({ provider: "codex", model: null, thinkingOptionId: null });
  });

  it("has no choice while the agent's provider is unknown", () => {
    expect(choiceAfterLiveChange({ modelId: "x" }, { agentProvider: null, saved })).toBeNull();
  });
});

describe("saving a choice", () => {
  beforeEach(() => {
    useBotListStore.setState({ byHost: {}, edits: {} });
  });

  it("sends the three fields for that Bot and puts the answer in the list", async () => {
    const answer = profile({ provider: "claude", model: "opus", thinkingOptionId: "high" });
    const updateBot = vi.fn(async () => answer);
    const client: BotChoiceClient = { updateBot };
    await saveBotChoice({
      client,
      serverId: "s1",
      botId: "devops",
      choice: { provider: "claude", model: "opus", thinkingOptionId: "high" },
    });
    expect(updateBot).toHaveBeenCalledWith({
      id: "devops",
      provider: "claude",
      model: "opus",
      thinkingOptionId: "high",
    });
    expect(useBotListStore.getState().byHost.s1?.bots).toContainEqual(answer);
  });

  it("goes one after another, so the profile ends on the last pick", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client: BotChoiceClient = {
      updateBot: vi.fn(async (options) => {
        order.push(`start ${options.model}`);
        if (options.model === "a") await first;
        order.push(`end ${options.model}`);
        return profile({ provider: options.provider, model: options.model });
      }),
    };
    const one = saveBotChoice({
      client,
      serverId: "s1",
      botId: "devops",
      choice: { provider: "claude", model: "a", thinkingOptionId: null },
    });
    const two = saveBotChoice({
      client,
      serverId: "s1",
      botId: "devops",
      choice: { provider: "claude", model: "b", thinkingOptionId: null },
    });
    release();
    await Promise.all([one, two]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("does not stop the next save when one fails", async () => {
    const client: BotChoiceClient = {
      updateBot: vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(profile({ provider: "claude", model: "b" })),
    };
    await expect(
      saveBotChoice({
        client,
        serverId: "s1",
        botId: "devops",
        choice: { provider: "claude", model: "a", thinkingOptionId: null },
      }),
    ).rejects.toThrow("offline");
    await expect(
      saveBotChoice({
        client,
        serverId: "s1",
        botId: "devops",
        choice: { provider: "claude", model: "b", thinkingOptionId: null },
      }),
    ).resolves.toMatchObject({ model: "b" });
  });
});

describe("when the form's choice is saved", () => {
  const form = { provider: "claude", model: "opus", thinkingOptionId: "high" };
  const ready = {
    touched: true,
    canSave: true,
    loading: false,
    form,
    saved: null,
    lastTried: null,
  };

  it("saves a pick the user made", () => {
    expect(choiceToSave(ready)).toEqual(form);
  });

  it("saves nothing before a control was touched: the form fills its defaults by itself", () => {
    expect(choiceToSave({ ...ready, touched: false })).toBeNull();
  });

  it("saves nothing on a host that keeps no Bot profiles", () => {
    expect(choiceToSave({ ...ready, canSave: false })).toBeNull();
  });

  it("waits while the models load, and for a form that has no model yet", () => {
    expect(choiceToSave({ ...ready, loading: true })).toBeNull();
    expect(choiceToSave({ ...ready, form: null })).toBeNull();
  });

  it("does not save what the profile already has, or what it just tried", () => {
    expect(choiceToSave({ ...ready, saved: { ...form } })).toBeNull();
    expect(choiceToSave({ ...ready, lastTried: { ...form } })).toBeNull();
    expect(choiceToSave({ ...ready, saved: { ...form, model: "sonnet" } })).toEqual(form);
  });
});

describe("the model a running agent reports", () => {
  const catalog = [{ id: "opus", aliases: ["claude-opus-4-8"] }, { id: "sonnet" }];

  it("is a catalog id, whether the runtime says the id or an alias", () => {
    expect(catalogModelOf("opus", catalog)).toBe("opus");
    expect(catalogModelOf("claude-opus-4-8", catalog)).toBe("opus");
  });

  it("is no model when the catalog does not know it, or is not loaded, or the agent has none", () => {
    expect(catalogModelOf("mystery", catalog)).toBeNull();
    expect(catalogModelOf("opus", null)).toBeNull();
    expect(catalogModelOf(null, catalog)).toBeNull();
    expect(catalogModelOf("", catalog)).toBeNull();
  });
});
