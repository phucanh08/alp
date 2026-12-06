import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import { getParentAddressFromLabels } from "@alp/protocol/agent-labels";
import type { Logger } from "pino";

import { BOT_METADATA_KEY, isBotAgentMetadata } from "../bot-tool-policy.js";
import type { AgentPermissionRequest } from "../agent-sdk-types.js";
import { decideBotCall, type AutonomyResolvers } from "./policy.js";
import type { BotAutonomyStore } from "./store.js";

const DECISION_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("autonomy check timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface BotCandidate {
  id: string;
  labels: Record<string, string>;
  metadata: Record<string, unknown> | undefined;
}

export type PermissionAutoApproval = { approve: true } | { approve: false };

/** The Bot's id: `alp.bot-id` when a future multi-Bot setup sets it, the single default today. */
export function botIdOf(metadata: Record<string, unknown> | undefined): string {
  const value = metadata?.[`${BOT_METADATA_KEY}-id`];
  return typeof value === "string" && value.length > 0 ? value : DEFAULT_BOT_ID;
}

/**
 * Decides whether a permission request raised by the Bot is covered by an active grant. Runs in the
 * daemon on the Bot's own host. Grants are read from disk on every call, so a revoke takes effect
 * on the next request.
 *
 * A caller counts as the Bot only if it carries the Bot metadata and has no parent: no agent tool
 * can set metadata, and an agent-created agent always has a parent label.
 */
export class BotAutonomyGate {
  constructor(
    private readonly deps: {
      store: BotAutonomyStore;
      resolvers: AutonomyResolvers;
      logger: Logger;
    },
  ) {}

  async evaluate(
    bot: BotCandidate,
    request: AgentPermissionRequest,
  ): Promise<PermissionAutoApproval> {
    if (!isBotAgentMetadata(bot.metadata)) return { approve: false };
    if (getParentAddressFromLabels(bot.labels, this.deps.resolvers.localServerId)) {
      return { approve: false };
    }
    if (request.kind !== "tool") return { approve: false };
    const botId = botIdOf(bot.metadata);
    try {
      const grants = await this.deps.store.list(botId);
      const decision = await withTimeout(
        decideBotCall({
          botAgentId: bot.id,
          grants,
          permissionName: request.name,
          input: (request.input ?? {}) as Record<string, unknown>,
          resolvers: this.deps.resolvers,
        }),
        DECISION_TIMEOUT_MS,
      );
      // A revoke or expiry during the (possibly remote) checks above must still win.
      if (
        decision.allow &&
        !(await this.deps.store.list(botId)).some((g) => g.id === decision.grant.id)
      ) {
        return { approve: false };
      }
      if (!decision.allow) {
        if (grants.length > 0) {
          await this.deps.store.audit({
            event: "call.prompted",
            botId,
            initiator: `agent:${bot.id}`,
            detail: { tool: request.name, reason: decision.reason },
          });
        }
        return { approve: false };
      }
      await this.deps.store.audit({
        event: "call.auto_approved",
        botId,
        initiator: `agent:${bot.id}`,
        grantId: decision.grant.id,
        detail: { tool: request.name, action: decision.action, ...decision.detail },
      });
      return { approve: true };
    } catch (error) {
      // Any failure keeps the prompt: a broken check must never approve.
      this.deps.logger.warn({ err: error, agentId: bot.id }, "bot autonomy check failed");
      return { approve: false };
    }
  }
}
