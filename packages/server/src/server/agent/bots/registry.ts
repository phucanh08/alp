import { readFile } from "node:fs/promises";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import { BOT_ID_PATTERN } from "@alp/protocol/bots";
import type { Logger } from "pino";
import { z } from "zod";

import { writeJsonFileAtomic } from "../../atomic-file.js";

/** The Bot of every setup from before several Bots lives here unless an agent says otherwise. */
export const DEFAULT_BOT_DIRECTORY_NAME = "alp-bot";

const BotRecordSchema = z.object({
  id: z.string().regex(BOT_ID_PATTERN),
  specialty: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  // Absent in a file from before it, which reads as the model's default.
  thinkingOptionId: z.string().nullable().optional(),
  projects: z.array(z.string()),
  directory: z.string().refine((value) => path.isAbsolute(value), "must be an absolute path"),
});
export type BotRecord = z.infer<typeof BotRecordSchema>;

/** The array order is the Bots' order; `default` is always in it. */
const BotsFileSchema = z
  .object({ version: z.literal(1), bots: z.array(BotRecordSchema) })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    const directories = new Set<string>();
    for (const bot of file.bots) {
      const directory = path.resolve(bot.directory);
      if (directories.has(directory)) {
        ctx.addIssue({ code: "custom", message: `Two Bots share the directory ${directory}` });
      }
      directories.add(directory);
      if (seen.has(bot.id)) {
        ctx.addIssue({ code: "custom", message: `Bot id "${bot.id}" appears twice` });
      }
      seen.add(bot.id);
    }
    if (!seen.has(DEFAULT_BOT_ID)) {
      ctx.addIssue({ code: "custom", message: `The "${DEFAULT_BOT_ID}" Bot is missing` });
    }
  });

/** The file exists but cannot be read as the registry; it is left exactly as it is. */
export class BotRegistryCorruptError extends Error {
  constructor(
    readonly filePath: string,
    reason: string,
  ) {
    super(
      `${filePath} cannot be read (${reason}). Fix it or restore it from a backup; Alp will not overwrite it while it is broken. Deleting it makes Alp forget every Bot except the default one, and the tasks of those Bots wait in tasks.json until the Bots are added again.`,
    );
    this.name = "BotRegistryCorruptError";
  }
}

export interface BotRegistryOptions {
  alpHome: string;
  homeDir: () => string;
  /** The directory of the oldest live agent tagged as the default Bot, or null when there is none. */
  findDefaultDirectory: () => Promise<string | null>;
  logger: Logger;
}

/**
 * Bot profiles in `$ALP_HOME/bots/bots.json`. The daemon is their only owner. Until the file
 * exists the registry holds just the default Bot, built from the Bot that is already there; that is
 * only ever read, so a machine with one Bot gets no new file until the user adds or edits something.
 * Names and icons are not here: they stay in each Bot's `MEMORY.md`.
 */
export class BotRegistry {
  private readonly filePath: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: BotRegistryOptions) {
    this.filePath = path.join(options.alpHome, "bots", "bots.json");
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async derivedDefault(): Promise<BotRecord> {
    const directory =
      (await this.options.findDefaultDirectory().catch((error: unknown) => {
        this.options.logger.warn({ err: error }, "could not find the default Bot's directory");
        return null;
      })) ?? path.join(this.options.homeDir(), DEFAULT_BOT_DIRECTORY_NAME);
    return {
      id: DEFAULT_BOT_ID,
      specialty: "",
      provider: null,
      model: null,
      projects: [],
      directory,
    };
  }

  private async readFileOrDerive(): Promise<{ bots: BotRecord[]; persisted: boolean }> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { bots: [await this.derivedDefault()], persisted: false };
      }
      throw new BotRegistryCorruptError(this.filePath, (error as Error).message);
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      throw new BotRegistryCorruptError(this.filePath, (error as Error).message);
    }
    const parsed = BotsFileSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new BotRegistryCorruptError(
        this.filePath,
        issue ? `${issue.path.join(".") || "file"}: ${issue.message}` : "invalid",
      );
    }
    return { bots: parsed.data.bots, persisted: true };
  }

  /** Never writes. */
  list(): Promise<BotRecord[]> {
    return this.serialize(async () => (await this.readFileOrDerive()).bots);
  }

  /** The profile file exists and can be read: what it lists is the user's, not a derived default. */
  async isSaved(): Promise<boolean> {
    return this.serialize(async () => (await this.readFileOrDerive()).persisted);
  }

  async get(id: string): Promise<BotRecord | null> {
    return (await this.list()).find((bot) => bot.id === id) ?? null;
  }

  /**
   * Reads, lets `change` edit the list, then writes it. The first write also saves the default
   * Bot as it was derived. A broken file throws before anything is written.
   */
  mutate<T>(change: (bots: BotRecord[]) => { bots: BotRecord[]; result: T }): Promise<T> {
    return this.serialize(async () => {
      const { bots } = await this.readFileOrDerive();
      const next = change(bots);
      await writeJsonFileAtomic(this.filePath, { version: 1, bots: next.bots });
      return next.result;
    });
  }
}
