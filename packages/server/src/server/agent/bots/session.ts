import type { SessionInboundMessage, SessionOutboundMessage } from "@alp/protocol/messages";

import { BotRegistryCorruptError } from "./registry.js";
import { BotRequestError, type BotProfileService } from "./service.js";

type Inbound<T extends SessionInboundMessage["type"]> = Extract<SessionInboundMessage, { type: T }>;

export interface BotProfilesSessionHost {
  emit(message: SessionOutboundMessage): void;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof BotRequestError || error instanceof BotRegistryCorruptError) {
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

/**
 * RPC surface for Bot profiles. Create, update and delete need `access.manage` (checked before
 * dispatch in `operation-permissions.ts`). They are the only way a profile changes: no agent tool
 * reaches this class.
 */
export class BotProfilesSession {
  constructor(
    private readonly options: {
      host: BotProfilesSessionHost;
      /** Absent on a daemon that does not keep Bot profiles; every request is then ignored. */
      service: BotProfileService | undefined;
      clientId: string;
    },
  ) {}

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    const service = this.options.service;
    if (!service) return undefined;
    switch (msg.type) {
      case "bot.profiles.list.request":
        return this.handleList(msg, service);
      case "bot.profile.create.request":
        return this.handleCreate(msg, service);
      case "bot.profile.update.request":
        return this.handleUpdate(msg, service);
      case "bot.profile.delete.request":
        return this.handleDelete(msg, service);
      default:
        return undefined;
    }
  }

  private async handleList(
    msg: Inbound<"bot.profiles.list.request">,
    service: BotProfileService,
  ): Promise<void> {
    try {
      const bots = await service.list();
      this.options.host.emit({
        type: "bot.profiles.list.response",
        payload: {
          requestId: msg.requestId,
          bots,
          botsDirectory: await service.botsDirectory(),
          error: null,
        },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.profiles.list.response",
        payload: {
          requestId: msg.requestId,
          bots: [],
          error: messageOf(error, "Failed to list Bots"),
        },
      });
    }
  }

  private async handleCreate(
    msg: Inbound<"bot.profile.create.request">,
    service: BotProfileService,
  ): Promise<void> {
    try {
      const { type: _type, requestId: _requestId, ...input } = msg;
      const bot = await service.create(input);
      this.options.host.emit({
        type: "bot.profile.create.response",
        payload: { requestId: msg.requestId, bot, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.profile.create.response",
        payload: {
          requestId: msg.requestId,
          bot: null,
          error: messageOf(error, "Failed to create the Bot"),
        },
      });
    }
  }

  private async handleUpdate(
    msg: Inbound<"bot.profile.update.request">,
    service: BotProfileService,
  ): Promise<void> {
    try {
      const { type: _type, requestId: _requestId, ...input } = msg;
      const bot = await service.update(input);
      this.options.host.emit({
        type: "bot.profile.update.response",
        payload: { requestId: msg.requestId, bot, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.profile.update.response",
        payload: {
          requestId: msg.requestId,
          bot: null,
          error: messageOf(error, "Failed to update the Bot"),
        },
      });
    }
  }

  private async handleDelete(
    msg: Inbound<"bot.profile.delete.request">,
    service: BotProfileService,
  ): Promise<void> {
    try {
      await service.remove(msg.id, `client:${this.options.clientId}`);
      this.options.host.emit({
        type: "bot.profile.delete.response",
        payload: { requestId: msg.requestId, deleted: true, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.profile.delete.response",
        payload: {
          requestId: msg.requestId,
          deleted: false,
          error: messageOf(error, "Failed to remove the Bot"),
        },
      });
    }
  }
}
