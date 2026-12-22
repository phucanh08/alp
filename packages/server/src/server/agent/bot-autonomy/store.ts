import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import {
  BotAutonomyGrantSchema,
  DEFAULT_BOT_ID,
  type BotAutonomyGrant,
} from "@alp/protocol/bot-autonomy";
import type { Logger } from "pino";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";

const GrantsFileSchema = z.object({
  version: z.literal(1),
  grants: z.array(BotAutonomyGrantSchema),
});

export interface AuditEntry {
  event:
    | "grant.created"
    | "grant.revoked"
    | "grant.expired"
    | "call.auto_approved"
    | "call.prompted";
  at: string;
  botId: string;
  /** Who did it: the client that confirmed the grant, or the Bot agent for an auto-approved call. */
  initiator: string;
  grantId?: string;
  detail?: Record<string, unknown>;
}

export interface CreateGrantInput {
  botId?: string;
  serverId: string;
  directory: string;
  expiresInMs?: number | null;
  createdBy: string;
}

/**
 * Grants live in `$ALP_HOME/bot-autonomy/`, never under `~/alp-bot` or in memory files the Bot can
 * write. Only active grants are stored; the append-only audit log keeps the history. Grants are
 * keyed by Bot id, not by agent id, so `/clear` (a new Bot agent) keeps them.
 */
export class BotAutonomyStore {
  private readonly grantsPath: string;
  private readonly auditPath: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: { alpHome: string; logger: Logger; now?: () => Date }) {
    const dir = path.join(options.alpHome, "bot-autonomy");
    this.grantsPath = path.join(dir, "grants.json");
    this.auditPath = path.join(dir, "audit.jsonl");
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readAll(): Promise<BotAutonomyGrant[]> {
    let raw: string;
    try {
      raw = await readFile(this.grantsPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const parsed = GrantsFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      // A corrupt file grants nothing: every call keeps prompting.
      this.options.logger.error({ issues: parsed.error.issues }, "bot autonomy grants unreadable");
      return [];
    }
    return parsed.data.grants;
  }

  private isActive(grant: BotAutonomyGrant): boolean {
    return grant.expiresAt === null || Date.parse(grant.expiresAt) > this.now().getTime();
  }

  private async writeAll(grants: BotAutonomyGrant[]): Promise<void> {
    await writeJsonFileAtomic(this.grantsPath, { version: 1, grants });
  }

  private async appendAudit(entry: Omit<AuditEntry, "at">): Promise<void> {
    await mkdir(path.dirname(this.auditPath), { recursive: true });
    const line: AuditEntry = { at: this.now().toISOString(), ...entry };
    await appendFile(this.auditPath, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }

  async audit(entry: Omit<AuditEntry, "at">): Promise<void> {
    await this.serialize(() => this.appendAudit(entry));
  }

  /** Active grants for a Bot. An expired grant is dropped on the next write and never matches. */
  async list(botId: string = DEFAULT_BOT_ID): Promise<BotAutonomyGrant[]> {
    const all = await this.serialize(() => this.readAll());
    return all.filter((grant) => grant.botId === botId && this.isActive(grant));
  }

  async create(input: CreateGrantInput): Promise<BotAutonomyGrant> {
    const grant = await this.serialize(async () => {
      const now = this.now();
      const created: BotAutonomyGrant = {
        id: `bag_${randomBytes(6).toString("hex")}`,
        botId: input.botId ?? DEFAULT_BOT_ID,
        serverId: input.serverId,
        directory: input.directory,
        createdAt: now.toISOString(),
        expiresAt:
          input.expiresInMs == null
            ? null
            : new Date(now.getTime() + input.expiresInMs).toISOString(),
        createdBy: input.createdBy,
      };
      const existing = (await this.readAll()).filter((g) => this.isActive(g));
      // One grant per Bot, host and directory: granting again replaces it.
      const kept = existing.filter(
        (g) =>
          !(
            g.botId === created.botId &&
            g.serverId === created.serverId &&
            g.directory === created.directory
          ),
      );
      // Audit first: a grant that cannot be recorded is not created.
      await this.appendAudit({
        event: "grant.created",
        botId: created.botId,
        initiator: input.createdBy,
        grantId: created.id,
        detail: {
          serverId: created.serverId,
          directory: created.directory,
          expiresAt: created.expiresAt,
        },
      });
      await this.writeAll([...kept, created]);
      return created;
    });
    return grant;
  }

  async revoke(grantId: string, revokedBy: string): Promise<BotAutonomyGrant | null> {
    const removed = await this.serialize(async () => {
      const all = await this.readAll();
      const target = all.find((g) => g.id === grantId) ?? null;
      if (!target) return null;
      await this.writeAll(all.filter((g) => g.id !== grantId && this.isActive(g)));
      await this.appendAudit({
        event: "grant.revoked",
        botId: target.botId,
        initiator: revokedBy,
        grantId: target.id,
        detail: { serverId: target.serverId, directory: target.directory },
      });
      return target;
    });
    return removed;
  }

  /** Revokes every grant a Bot holds, as when the Bot is removed. Returns how many it dropped. */
  async revokeAllForBot(botId: string, revokedBy: string): Promise<number> {
    return this.serialize(async () => {
      const all = await this.readAll();
      const mine = all.filter((g) => g.botId === botId);
      if (mine.length === 0) return 0;
      for (const grant of mine) {
        await this.appendAudit({
          event: "grant.revoked",
          botId,
          initiator: revokedBy,
          grantId: grant.id,
          detail: { serverId: grant.serverId, directory: grant.directory, reason: "bot removed" },
        });
      }
      await this.writeAll(all.filter((g) => g.botId !== botId && this.isActive(g)));
      return mine.length;
    });
  }
}
