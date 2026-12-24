import { promises as fs } from "node:fs";
import os from "node:os";

import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import type { SessionInboundMessage, SessionOutboundMessage } from "@alp/protocol/messages";

import { isTooBroadForProject, normalizeRemotePath, resolveLocalPath } from "./scope.js";
import type { BotAutonomyStore } from "./store.js";

type Inbound<T extends SessionInboundMessage["type"]> = Extract<SessionInboundMessage, { type: T }>;

export interface BotAutonomySessionHost {
  emit(message: SessionOutboundMessage): void;
}

/** The directory a grant may name: a real project directory, never the filesystem root or $HOME or above it. */
async function validateDirectory(input: { directory: string; local: boolean }): Promise<string> {
  if (!input.local) {
    const normalized = normalizeRemotePath(input.directory);
    // Roots and home directories (`/`, `/home/u`, `/Users/u`, `C:\\Users\\u`) are never a project.
    const tooBroad =
      !normalized ||
      /^(\/|[A-Za-z]:\\?)$/.test(normalized) ||
      /^\/(home|Users|root)(\/[^/]+)?$/.test(normalized) ||
      /^[A-Za-z]:\\Users(\\[^\\]+)?$/i.test(normalized);
    if (!normalized || tooBroad) {
      throw new Error("Grant directory must be an absolute project path without '..'");
    }
    return normalized;
  }
  const stat = await fs.stat(input.directory).catch(() => null);
  if (!stat?.isDirectory()) throw new Error("Grant directory does not exist on this host");
  const real = await resolveLocalPath(input.directory);
  const home = await resolveLocalPath(os.homedir());
  if (isTooBroadForProject(real, home)) {
    throw new Error("Grant directory must be a project directory below your home directory");
  }
  return real;
}

/**
 * RPC surface for autonomy grants. Create and revoke need `access.manage` (checked before dispatch
 * in `operation-permissions.ts`). They are the only way a grant comes into being: no agent tool
 * reaches this class.
 */
export class BotAutonomySession {
  constructor(
    private readonly options: {
      host: BotAutonomySessionHost;
      /** Absent on a daemon that does not store grants; every request is then ignored. */
      store: BotAutonomyStore | undefined;
      /** Tells whether a Bot id belongs to a Bot this daemon knows; a grant needs one. */
      bots?: { has(botId: string): Promise<boolean> };
      localServerId: string;
      clientId: string;
    },
  ) {}

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    if (!this.options.store) return undefined;
    switch (msg.type) {
      case "bot.autonomy.grants.list.request":
        return this.handleList(msg, this.options.store);
      case "bot.autonomy.grant.create.request":
        return this.handleCreate(msg, this.options.store);
      case "bot.autonomy.grant.revoke.request":
        return this.handleRevoke(msg, this.options.store);
      default:
        return undefined;
    }
  }

  async handleList(
    msg: Inbound<"bot.autonomy.grants.list.request">,
    store: BotAutonomyStore,
  ): Promise<void> {
    try {
      const grants = await store.list(msg.botId);
      this.options.host.emit({
        type: "bot.autonomy.grants.list.response",
        payload: { requestId: msg.requestId, grants, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.autonomy.grants.list.response",
        payload: {
          requestId: msg.requestId,
          grants: [],
          error: error instanceof Error ? error.message : "Failed to list grants",
        },
      });
    }
  }

  async handleCreate(
    msg: Inbound<"bot.autonomy.grant.create.request">,
    store: BotAutonomyStore,
  ): Promise<void> {
    try {
      const botId = msg.botId ?? DEFAULT_BOT_ID;
      if (this.options.bots && !(await this.options.bots.has(botId))) {
        throw new Error(`No Bot with id "${botId}"`);
      }
      const directory = await validateDirectory({
        directory: msg.directory,
        local: msg.serverId === this.options.localServerId,
      });
      const grant = await store.create({
        botId: msg.botId,
        serverId: msg.serverId,
        directory,
        expiresInMs: msg.expiresInMs,
        createdBy: `client:${this.options.clientId}`,
      });
      // The Bot may have been removed while the directory was checked. Removal revokes again after
      // the profile is gone, so a grant saved before then is dropped there and one saved after
      // sees the Bot missing here. If this check itself fails, the grant is dropped too.
      try {
        if (this.options.bots && !(await this.options.bots.has(botId))) {
          throw new Error(`No Bot with id "${botId}"`);
        }
      } catch (error) {
        await store.revoke(grant.id, `client:${this.options.clientId}`).catch(() => undefined);
        throw error;
      }
      this.options.host.emit({
        type: "bot.autonomy.grant.create.response",
        payload: { requestId: msg.requestId, grant, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.autonomy.grant.create.response",
        payload: {
          requestId: msg.requestId,
          grant: null,
          error: error instanceof Error ? error.message : "Failed to create grant",
        },
      });
    }
  }

  async handleRevoke(
    msg: Inbound<"bot.autonomy.grant.revoke.request">,
    store: BotAutonomyStore,
  ): Promise<void> {
    try {
      const removed = await store.revoke(msg.grantId, `client:${this.options.clientId}`);
      this.options.host.emit({
        type: "bot.autonomy.grant.revoke.response",
        payload: { requestId: msg.requestId, revoked: removed !== null, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "bot.autonomy.grant.revoke.response",
        payload: {
          requestId: msg.requestId,
          revoked: false,
          error: error instanceof Error ? error.message : "Failed to revoke grant",
        },
      });
    }
  }
}
