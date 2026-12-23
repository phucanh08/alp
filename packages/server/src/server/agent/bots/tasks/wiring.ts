import type { Logger } from "pino";

import type { AgentManager } from "../../agent-manager.js";
import type { AgentStorage } from "../../agent-storage.js";
import type { AgentMessageDelivery } from "../../agent-messages/index.js";
import { botIdOf } from "../../bot-tool-policy.js";
import type { MessageReceipts } from "../../../message-receipts/index.js";
import type { BotAgentOpening } from "../agent-opener.js";
import { BotTaskDispatcher } from "./dispatcher.js";
import { createBotTaskRuntime, isTopLevelBotAgent } from "./runtime.js";
import { BotTaskResultNotifier, createBotTaskResultRuntime } from "./result-delivery.js";
import { BotTaskService } from "./service.js";
import { BotTaskStore } from "./store.js";

export interface BotTasksDependencies {
  alpHome: string;
  agentManager: Pick<
    AgentManager,
    | "getAgent"
    | "subscribe"
    | "hasInFlightRun"
    | "hasPendingPermissions"
    | "getAgentWaitingOn"
    | "hasPendingWakeup"
    | "cancelAgentRun"
    | "onStop"
  >;
  agentStorage: Pick<AgentStorage, "listActive" | "get" | "onRecordChange">;
  messages: () => Pick<AgentMessageDelivery, "enqueue" | "hasPending" | "withdraw">;
  receipts: () => Pick<MessageReceipts, "accept">;
  hasBot: (botId: string) => Promise<boolean>;
  /** The Bot profile file exists and can be read (see `BotTaskService`). */
  profilesSaved: () => Promise<boolean>;
  /** Opens the agent of a Bot that has tasks and none running. */
  openAgent: (botId: string) => Promise<BotAgentOpening>;
  /**
   * Calls `listener` when something that kept a Bot's agent from opening may have changed (a
   * provider's state). Returns what stops it.
   */
  onOpenConditionsChange?: (listener: () => void) => () => void;
  /** The name a Bot goes by, for the result message to the Main that gave it a task. */
  botName?: (botId: string) => Promise<string | null>;
  logger: Logger;
}

export interface BotTasks {
  service: BotTaskService;
  dispatcher: BotTaskDispatcher;
  /** Brings a finished task's result back to the Main that gave it ([docs/bot-tasks.md]). */
  results: BotTaskResultNotifier;
  /**
   * Starts reacting to agents and to the queue: a turn that ends, an agent that is archived, a
   * task that is added. Returns what stops it.
   */
  attach(): () => void;
}

export function createBotTasks(deps: BotTasksDependencies): BotTasks {
  const logger = deps.logger.child({ module: "bot-tasks" });
  const store = new BotTaskStore({ alpHome: deps.alpHome });
  const runtime = createBotTaskRuntime(deps);
  const dispatcher = new BotTaskDispatcher({
    store,
    runtime,
    logger,
    now: Date.now,
    schedule: (delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  });
  const results = new BotTaskResultNotifier({
    store,
    runtime: createBotTaskResultRuntime(deps),
    ...(deps.botName ? { botName: deps.botName } : {}),
    logger,
    schedule: (delayMs, callback) => {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  });
  const service = new BotTaskService({
    store,
    dispatcher,
    runtime,
    hasBot: deps.hasBot,
    profilesSaved: deps.profilesSaved,
    logger,
  });

  const isBotAgent = (agentId: string): boolean => {
    const agent = deps.agentManager.getAgent(agentId);
    return agent !== null && botIdOf(agent.metadata) !== null;
  };

  return {
    service,
    dispatcher,
    results,
    attach() {
      const stops = [
        // The queue moves when a task is added, answered or finished.
        store.onChange(() => {
          dispatcher.poke();
          results.poke();
        }),
        deps.agentManager.subscribe(
          (event) => {
            switch (event.type) {
              case "agent_state":
                if (botIdOf(event.agent.metadata) !== null) dispatcher.poke();
                return;
              case "agent_removed":
                dispatcher.poke();
                return;
              case "background_work":
              case "waiting_on":
                if (isBotAgent(event.agentId)) dispatcher.poke();
                return;
              case "agent_stream": {
                if (!isBotAgent(event.agentId)) return;
                const turn = event.event;
                if (turn.type === "turn_started") {
                  dispatcher.turnStarted(event.agentId);
                } else if (turn.type === "turn_completed") {
                  dispatcher.turnEnded(event.agentId, { kind: "completed" });
                } else if (turn.type === "turn_canceled") {
                  dispatcher.turnEnded(event.agentId, { kind: "canceled" });
                } else if (turn.type === "turn_failed" && !turn.usageLimit) {
                  // A usage limit lifts by itself and the agent continues, so the task goes on.
                  dispatcher.turnEnded(event.agentId, {
                    kind: "failed",
                    error: turn.error,
                    ...(turn.authFailure ? { auth: true } : {}),
                  });
                }
                return;
              }
              default:
                return;
            }
          },
          { replayState: false },
        ),
        // Only a real Stop parks a task; a message that replaces the turn does not.
        deps.agentManager.onStop((agentId) => {
          if (isBotAgent(agentId)) dispatcher.stopped(agentId);
        }),
        ...(deps.onOpenConditionsChange
          ? [deps.onOpenConditionsChange(() => dispatcher.openConditionsChanged())]
          : []),
        // An agent archived or created while it was not loaded still changes where tasks go.
        deps.agentStorage.onRecordChange(({ previous, next }) => {
          // A Main archived before its result arrived: the result ends as `recipient_closed`.
          if (previous?.archivedAt !== next?.archivedAt || !next) results.poke();
          const record = next ?? previous;
          if (!record || !isTopLevelBotAgent(record)) return;
          if (previous?.archivedAt !== next?.archivedAt || !previous || !next) dispatcher.poke();
        }),
      ];
      return () => {
        for (const stop of stops) stop();
        dispatcher.close();
        results.close();
      };
    },
  };
}
