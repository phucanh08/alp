// @vitest-environment jsdom

import type { DaemonClient } from "@alp/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotAgentRef } from "@/bot/use-existing-bot-agent";
import { BotTabProvider, botPanelRegistration, type BotTabValue } from "@/panels/bot-panel";
import { useSessionStore, type Agent } from "@/stores/session-store";

const SERVER_ID = "server-bot-tab";
const AGENT_ID = "agent-bot";
const AT = new Date("2026-12-24T08:00:00.000Z");
const OPEN_TURN: Agent["turn"] = {
  phase: "open",
  turnId: "turn-1",
  startedAt: AT,
  cancellationRequestId: null,
};

function botAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: AT,
    updatedAt: AT,
    lastUserMessageAt: null,
    lastActivityAt: AT,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Alpha",
    cwd: "/tmp/alpha",
    model: null,
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    labels: {},
    ...overrides,
  };
}

function putAgent(agent: Agent): void {
  useSessionStore.getState().setAgents(SERVER_ID, new Map([[agent.id, agent]]));
}

function botTab(agent: BotAgentRef | null, botId: string): BotTabValue {
  return { botId, name: "Alpha", icon: "🦊", agent, body: <div /> };
}

function describeBotTab(agent: BotAgentRef | null, botId = "alpha") {
  const value = botTab(agent, botId);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BotTabProvider value={value}>{children}</BotTabProvider>
  );
  return renderHook(
    () =>
      botPanelRegistration.useDescriptor(
        { kind: "bot", botId },
        { serverId: SERVER_ID, workspaceId: "wks", tabId: `bot_${botId}` },
      ),
    { wrapper },
  );
}

const ref: BotAgentRef = { serverId: SERVER_ID, agentId: AGENT_ID };

describe("the Bot tab's status", () => {
  beforeEach(() => {
    useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
  });

  afterEach(() => {
    cleanup();
    useSessionStore.getState().clearSession(SERVER_ID);
  });

  it("shows nothing before the Bot has an agent", () => {
    const { result } = describeBotTab(null);
    expect(result.current.statusBucket).toBeNull();
  });

  it("shows its current agent running, as that agent's own tab would", () => {
    putAgent(botAgent({ status: "running", turn: OPEN_TURN }));
    const { result } = describeBotTab(ref);
    expect(result.current.statusBucket).toBe("running");
  });

  it("shows a permission the agent waits on as needing input", () => {
    putAgent(
      botAgent({
        pendingPermissions: [{ id: "perm-1" } as Agent["pendingPermissions"][number]],
      }),
    );
    const { result } = describeBotTab(ref);
    expect(result.current.statusBucket).toBe("needs_input");
  });

  it("shows an error the agent stopped on", () => {
    putAgent(botAgent({ requiresAttention: true, attentionReason: "error" }));
    const { result } = describeBotTab(ref);
    expect(result.current.statusBucket).toBe("failed");
  });

  it("follows the agent from running back to idle", () => {
    putAgent(botAgent({ status: "running", turn: OPEN_TURN }));
    const { result } = describeBotTab(ref);
    expect(result.current.statusBucket).toBe("running");
    act(() => putAgent(botAgent()));
    expect(result.current.statusBucket).toBe("done");
  });
});
