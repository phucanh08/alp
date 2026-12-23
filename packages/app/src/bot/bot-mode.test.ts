import { describe, expect, it, vi } from "vitest";
import type { AgentModelDefinition, AgentProvider } from "@alp/protocol/agent-types";
import type { AgentProviderDefinition } from "@alp/protocol/provider-manifest";
import type { AgentSnapshotPayload } from "@alp/protocol/messages";
import { sanitizeBotPreferences } from "@/create-agent-preferences/bot-scope";
import {
  resolveAgentForm,
  PENDING_AGENT_FORM_RESOLUTION,
  INITIAL_USER_MODIFIED,
  type AgentFormReducerState,
} from "@/provider-selection/resolve-agent-form";
import { startBotAgent, type BotAgentClient } from "./start-bot-agent";

const claude = {
  id: "claude",
  label: "Claude",
  description: "",
  defaultModeId: "default",
  modes: [
    { id: "default", label: "Always Ask" },
    { id: "acceptEdits", label: "Accept File Edits" },
    { id: "bypassPermissions", label: "Bypass Permissions" },
  ],
} as unknown as AgentProviderDefinition;
const models: AgentModelDefinition[] = [
  { provider: "claude", id: "opus", label: "Opus", isDefault: true },
  { provider: "claude", id: "sonnet", label: "Sonnet" },
];

function open(): AgentFormReducerState {
  const empty: AgentFormReducerState = {
    form: { provider: null, modeId: "", model: "", thinkingOptionId: "", systemPrompt: "" },
    userModified: INITIAL_USER_MODIFIED,
    resolution: PENDING_AGENT_FORM_RESOLUTION,
  };
  return resolveAgentForm(empty, {
    type: "INPUTS_CHANGED",
    serverId: "host",
    isVisible: true,
    isCreateFlow: true,
    isPreferencesLoading: false,
    hasSnapshot: true,
    // The Bot's profile names Claude; the mode comes only from the Bot's own remembered values.
    initialValues: { provider: "claude" as AgentProvider },
    preferences: sanitizeBotPreferences({}),
    allowedProviderMap: new Map([["claude" as AgentProvider, claude]]),
    providerModelsByProvider: new Map([["claude" as AgentProvider, models]]),
  });
}

function fakeClient() {
  const createAgent = vi.fn(
    async (_options: Parameters<BotAgentClient["createAgent"]>[0]) =>
      ({ id: "agent-1" }) as AgentSnapshotPayload,
  );
  const client: BotAgentClient = {
    createProjectDirectory: vi.fn(async () => ({ directoryPath: "/home/u/alp-bot" })),
    getProvidersSnapshot: vi.fn(async () => ({ entries: [] })),
    createAgent,
    sendAgentMessage: vi.fn(async () => ({})),
  };
  return { client, createAgent };
}

describe("a Claude Bot's mode in the first message's form", () => {
  it("opens in acceptEdits, whatever the chat's last mode was", () => {
    expect(open().form).toMatchObject({ provider: "claude", modeId: "acceptEdits" });
  });

  it("keeps a mode the user picked through a later model pick, and the pick reaches createAgent", async () => {
    let state = open();
    state = resolveAgentForm(state, { type: "SET_MODE_FROM_USER", modeId: "bypassPermissions" });
    state = resolveAgentForm(state, {
      type: "SET_MODEL_FROM_USER",
      modelId: "sonnet",
      availableModels: models,
      providerPrefs: sanitizeBotPreferences({}).providerPreferences?.claude,
    });
    expect(state.form).toMatchObject({ model: "sonnet", modeId: "bypassPermissions" });

    const { client, createAgent } = fakeClient();
    await startBotAgent({
      client,
      name: "Cafe",
      text: "hi",
      remembered: "/home/u/alp-bot",
      remember: vi.fn(),
      clientMessageId: "m-1",
      choice: {
        provider: "claude",
        model: state.form.model,
        thinkingOptionId: null,
        modeId: state.form.modeId,
        providerOptions: {},
      },
    });
    expect(createAgent.mock.calls[0][0]).toMatchObject({
      model: "sonnet",
      modeId: "bypassPermissions",
    });
  });

  it("is back on acceptEdits when the form opens again, as after /clear", () => {
    let state = open();
    state = resolveAgentForm(state, { type: "SET_MODE_FROM_USER", modeId: "bypassPermissions" });
    // The pick went through the Bot's remembered values on its way, and none of it stayed.
    const remembered = sanitizeBotPreferences({
      providerPreferences: { claude: { mode: "bypassPermissions" } },
    });
    expect(remembered.providerPreferences?.claude).toEqual({ mode: "acceptEdits" });
    expect(open().form.modeId).toBe("acceptEdits");
  });
});
