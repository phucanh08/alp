import { PARENT_AGENT_ID_LABEL } from "@alp/protocol/agent-labels";

import { botIdOf } from "../bot-tool-policy.js";

/** A create for a Bot that already has a live agent. The app opens that agent instead. */
export class BotAgentExistsError extends Error {
  readonly code = "bot_agent_exists";
  /** The wire carries it as `existingAgentId` next to the code. */
  readonly existingAgentId: string;

  constructor(
    readonly botId: string,
    readonly agentId: string,
  ) {
    super(`Bot "${botId}" already has an agent (${agentId}). Open it instead of creating another.`);
    this.name = "BotAgentExistsError";
    this.existingAgentId = agentId;
  }
}

/**
 * One Bot has one live agent, and two things can create it: the app, when the user writes the first
 * message, and the daemon, when the Bot has tasks and no agent. Each creation runs here, one at a
 * time per Bot, and looks for the agent again once it holds its turn, so whichever comes second
 * finds the first. The lock lives in this process: a restart takes the creation that was running
 * with it, and the next one looks at the stored agents.
 */
export class BotAgentGate {
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly findAgent: (botId: string) => Promise<string | null>) {}

  /** Runs `task` after every earlier task of the same Bot has finished, however it ended. */
  exclusive<T>(botId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(botId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => undefined);
    this.tails.set(botId, tail);
    // Nothing waits behind a finished Bot, so its entry goes with it.
    void tail.finally(() => {
      if (this.tails.get(botId) === tail) this.tails.delete(botId);
    });
    return run;
  }

  /**
   * The create path of a client. A request that makes an agent for a Bot, with no parent, fails
   * when the Bot already has a live one. Any other request goes straight through.
   */
  guardCreate<T>(
    request: {
      metadata?: Record<string, unknown> | undefined;
      labels?: Record<string, string> | undefined;
      callerAgentId?: string | undefined;
    },
    create: () => Promise<T>,
  ): Promise<T> {
    const botId = botIdOf(request.metadata);
    if (botId === null || request.callerAgentId || request.labels?.[PARENT_AGENT_ID_LABEL]) {
      return create();
    }
    return this.exclusive(botId, async () => {
      const existing = await this.findAgent(botId);
      if (existing !== null) throw new BotAgentExistsError(botId, existing);
      return create();
    });
  }
}
