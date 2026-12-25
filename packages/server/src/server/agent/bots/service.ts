import { promises as fs } from "node:fs";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@alp/protocol/bot-autonomy";
import {
  BOT_NAME_MAX_LENGTH,
  validateBotIcon,
  validateBotName,
  type BotMemoryProfile,
} from "@alp/protocol/bot-identity";
import { BOT_ID_PATTERN, BOT_SPECIALTY_MAX_LENGTH, type BotProfile } from "@alp/protocol/bots";
import type { Logger } from "pino";

import { isTooBroadForProject, resolveLocalPath } from "../bot-autonomy/scope.js";
import { readBotIdentity, writeBotIdentity } from "./identity.js";
import { BotRegistry, type BotRecord } from "./registry.js";

/** Where new Bots live, next to the home directory, apart from the default Bot's `~/alp-bot`. */
export const BOTS_DIRECTORY_NAME = "alp-bots";
const MAX_PROJECTS = 50;
const PROVIDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class BotRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotRequestError";
  }
}

export interface BotCreateInput {
  name: string;
  /** Omitted leaves the icon unset, `null` records that the user skipped it. */
  icon?: string | null;
  specialty?: string;
  provider?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  projects?: string[];
}

export interface BotUpdateInput {
  id: string;
  name?: string;
  icon?: string | null;
  specialty?: string;
  provider?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  projects?: string[];
}

/** What deleting a Bot has to undo outside its profile. The daemon wires these to its own state. */
export interface BotRemovalEffects {
  /** Archives the Bot's live agents (and, through them, their workers). */
  archiveBotAgents(botId: string): Promise<void>;
  /** Revokes every autonomy grant the Bot holds. */
  revokeBotGrants(botId: string, revokedBy: string): Promise<void>;
  /** Cancels the Bot's tasks that are not finished. */
  cancelBotTasks(botId: string): Promise<void>;
}

function nameOrThrow(raw: string): string {
  const result = validateBotName(raw);
  if (result.ok) return result.name;
  if (result.reason === "empty") throw new BotRequestError("The Bot needs a name");
  if (result.reason === "too-long") {
    throw new BotRequestError(`The Bot's name can have at most ${BOT_NAME_MAX_LENGTH} characters`);
  }
  throw new BotRequestError("The Bot's name has characters that are not allowed");
}

function iconOrThrow(raw: string): string {
  const result = validateBotIcon(raw);
  if (result.ok) return result.icon;
  throw new BotRequestError("The Bot's icon must be exactly one emoji");
}

function specialtyOrThrow(raw: string): string {
  const specialty = raw.trim();
  if (specialty.length > BOT_SPECIALTY_MAX_LENGTH) {
    throw new BotRequestError(
      `The Bot's specialty can have at most ${BOT_SPECIALTY_MAX_LENGTH} characters`,
    );
  }
  return specialty;
}

function providerOrThrow(raw: string): string {
  const provider = raw.trim();
  if (!PROVIDER_PATTERN.test(provider)) {
    throw new BotRequestError("The provider must be a provider id such as claude or codex");
  }
  return provider;
}

function thinkingOrThrow(raw: string): string {
  const level = raw.trim();
  if (level.length === 0 || level.length > 200 || CONTROL_CHARACTERS.test(level)) {
    throw new BotRequestError("The thinking level must be a level id");
  }
  return level;
}

function modelOrThrow(raw: string): string {
  const model = raw.trim();
  if (model.length === 0 || model.length > 200 || CONTROL_CHARACTERS.test(model)) {
    throw new BotRequestError("The model must be a model id");
  }
  return model;
}

/** A project is an existing directory on this host, never the filesystem root or $HOME or above. */
async function projectOrThrow(raw: string, homeDir: string): Promise<string> {
  if (!path.isAbsolute(raw)) {
    throw new BotRequestError(`Project "${raw}" must be an absolute path`);
  }
  const stat = await fs.stat(raw).catch(() => null);
  if (!stat?.isDirectory()) throw new BotRequestError(`Project "${raw}" is not a directory`);
  const real = await resolveLocalPath(raw);
  const home = await resolveLocalPath(homeDir);
  if (isTooBroadForProject(real, home)) {
    throw new BotRequestError(
      `Project "${raw}" must be a project directory below your home directory`,
    );
  }
  return real;
}

async function projectsOrThrow(raw: string[], homeDir: string): Promise<string[]> {
  if (raw.length > MAX_PROJECTS) {
    throw new BotRequestError(`A Bot can look after at most ${MAX_PROJECTS} projects`);
  }
  const real = await Promise.all(raw.map((project) => projectOrThrow(project, homeDir)));
  return [...new Set(real)];
}

/** `record` with the profile fields `input` sets. Throws on the first bad value. */
async function applyProfileChanges(
  record: BotRecord,
  input: BotUpdateInput,
  homeDir: string,
): Promise<BotRecord> {
  const next: BotRecord = { ...record };
  if (input.specialty !== undefined) next.specialty = specialtyOrThrow(input.specialty);
  if (input.provider !== undefined) {
    next.provider = input.provider === null ? null : providerOrThrow(input.provider);
    // A model belongs to its provider, so a new provider drops the old one's model.
    if (input.model === undefined && next.provider !== record.provider) next.model = null;
  }
  if (input.model !== undefined) {
    next.model = input.model === null ? null : modelOrThrow(input.model);
  }
  if (next.model !== null && next.provider === null) {
    throw new BotRequestError("A model needs a provider");
  }
  if (input.thinkingOptionId !== undefined) {
    next.thinkingOptionId =
      input.thinkingOptionId === null ? null : thinkingOrThrow(input.thinkingOptionId);
  } else if (next.model !== record.model) {
    // A thinking level belongs to its model, so a new model drops the old one's level.
    next.thinkingOptionId = null;
  }
  if ((next.thinkingOptionId ?? null) !== null && next.model === null) {
    throw new BotRequestError("A thinking level needs a model");
  }
  if (input.projects !== undefined) next.projects = await projectsOrThrow(input.projects, homeDir);
  return next;
}

/** The identity list with the name and icon `input` sets. A null icon records a skip. */
function applyIdentityChanges(current: BotMemoryProfile, input: BotUpdateInput): BotMemoryProfile {
  const identity = { ...current };
  if (input.name !== undefined) identity.name = nameOrThrow(input.name);
  if (input.icon !== undefined) {
    identity.icon = input.icon === null ? null : iconOrThrow(input.icon);
    identity.iconDecided = true;
  }
  return identity;
}

/** `Đỗ Việt Nam` becomes `do-viet-nam`; a name with no letters or digits falls back to `bot`. */
export function slugForBotName(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/đ/gu, "d")
    .replace(/Đ/gu, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32)
    .replace(/-+$/gu, "");
  return slug.length > 0 ? slug : "bot";
}

/**
 * The rules around Bot profiles: what the user may set, where a new Bot lives, and what deleting
 * one undoes. Every change goes through one queue, so two requests cannot pick the same id.
 */
export class BotProfileService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listListeners = new Set<() => void>();

  constructor(
    private readonly options: {
      registry: BotRegistry;
      homeDir: () => string;
      removal: BotRemovalEffects;
      /** Called after a Bot is created or changed, for what depends on its profile. */
      onChange?: (botId: string) => void;
      logger: Logger;
    },
  ) {}

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async toProfile(record: BotRecord): Promise<BotProfile> {
    const identity = await readBotIdentity(record.directory).catch((error: unknown) => {
      this.options.logger.warn(
        { err: error, botId: record.id },
        "could not read the Bot's name and icon",
      );
      return null;
    });
    return {
      id: record.id,
      name: identity?.name ?? null,
      icon: identity?.icon ?? null,
      specialty: record.specialty,
      provider: record.provider,
      model: record.model,
      thinkingOptionId: record.thinkingOptionId ?? null,
      projects: record.projects,
      directory: record.directory,
    };
  }

  /** Never writes: a machine with one Bot lists it without creating any file. */
  async list(): Promise<BotProfile[]> {
    const records = await this.options.registry.list();
    return Promise.all(records.map((record) => this.toProfile(record)));
  }

  /** Whether the profile file exists and can be read. A missing or broken one says nothing about which Bots were removed. */
  async profilesSaved(): Promise<boolean> {
    try {
      return await this.options.registry.isSaved();
    } catch {
      return false;
    }
  }

  async has(id: string): Promise<boolean> {
    return (await this.options.registry.get(id)) !== null;
  }

  /** The stored profile of a Bot, with what the daemon needs to open its agent. */
  record(id: string): Promise<BotRecord | null> {
    return this.options.registry.get(id);
  }

  private changed(botId: string): void {
    try {
      this.options.onChange?.(botId);
    } catch (error) {
      this.options.logger.warn({ err: error, botId }, "a Bot profile listener failed");
    }
    this.listChanged();
  }

  /**
   * Calls `listener` after any Bot is added, edited or removed, whoever asked (an app, the CLI).
   * Returns the call that stops it.
   */
  onListChange(listener: () => void): () => void {
    this.listListeners.add(listener);
    return () => this.listListeners.delete(listener);
  }

  private listChanged(): void {
    for (const listener of this.listListeners) {
      try {
        listener();
      } catch (error) {
        this.options.logger.warn({ err: error }, "a Bot list listener failed");
      }
    }
  }

  create(input: BotCreateInput): Promise<BotProfile> {
    return this.serialize(async () => {
      const name = nameOrThrow(input.name);
      const icon = typeof input.icon === "string" ? iconOrThrow(input.icon) : null;
      const specialty = specialtyOrThrow(input.specialty ?? "");
      const provider = input.provider == null ? null : providerOrThrow(input.provider);
      const model = input.model == null ? null : modelOrThrow(input.model);
      if (model !== null && provider === null) {
        throw new BotRequestError("A model needs a provider");
      }
      const thinkingOptionId =
        input.thinkingOptionId == null ? null : thinkingOrThrow(input.thinkingOptionId);
      if (thinkingOptionId !== null && model === null) {
        throw new BotRequestError("A thinking level needs a model");
      }
      const projects = await projectsOrThrow(input.projects ?? [], this.options.homeDir());

      const existing = await this.options.registry.list();
      const { id, directory } = await this.claimDirectory(
        slugForBotName(name),
        new Set(existing.map((bot) => bot.id)),
      );
      try {
        const identity: BotMemoryProfile = {
          name,
          icon,
          iconDecided: input.icon !== undefined,
        };
        await writeBotIdentity(directory, identity);
        const record: BotRecord = {
          id,
          specialty,
          provider,
          model,
          thinkingOptionId,
          projects,
          directory,
        };
        await this.options.registry.mutate((bots) => ({ bots: [...bots, record], result: null }));
        this.changed(id);
        return await this.toProfile(record);
      } catch (error) {
        // The directory is new and only this request knows it, so nothing else lives in it.
        await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    });
  }

  update(input: BotUpdateInput): Promise<BotProfile> {
    return this.serialize(async () => {
      const record = await this.options.registry.get(input.id);
      if (!record) throw new BotRequestError(`No Bot with id "${input.id}"`);
      const touchesIdentity = input.name !== undefined || input.icon !== undefined;
      const touchesProfile =
        input.specialty !== undefined ||
        input.provider !== undefined ||
        input.model !== undefined ||
        input.thinkingOptionId !== undefined ||
        input.projects !== undefined;
      if (!touchesIdentity && !touchesProfile) throw new BotRequestError("Nothing to change");

      // Check everything before the first write, so a bad field changes nothing.
      const next = await applyProfileChanges(record, input, this.options.homeDir());
      const before = touchesIdentity ? await readBotIdentity(record.directory) : null;
      const identity = before ? applyIdentityChanges(before, input) : null;

      if (identity) await writeBotIdentity(record.directory, identity);
      if (touchesProfile) {
        try {
          await this.options.registry.mutate((bots) => ({
            bots: bots.map((bot) => (bot.id === record.id ? next : bot)),
            result: null,
          }));
        } catch (error) {
          // Report one outcome: a failed edit changes neither the name nor the profile.
          if (before) {
            try {
              await writeBotIdentity(record.directory, before);
            } catch (undoError) {
              throw new BotRequestError(
                `Saving the profile failed (${errorText(error)}) and the old name could not be restored (${errorText(undoError)}); the Bot's name was changed`,
              );
            }
          }
          throw error;
        }
      }
      this.changed(record.id);
      return this.toProfile(next);
    });
  }

  /**
   * Removes the Bot from the registry. Its directory and memory stay on disk. The effects run
   * first, so a failure leaves the Bot in place and the request can be repeated.
   */
  remove(id: string, removedBy: string): Promise<void> {
    return this.serialize(async () => {
      if (id === DEFAULT_BOT_ID) throw new BotRequestError("The default Bot cannot be removed");
      const record = await this.options.registry.get(id);
      if (!record) throw new BotRequestError(`No Bot with id "${id}"`);
      await this.options.removal.archiveBotAgents(id);
      await this.options.removal.revokeBotGrants(id, removedBy);
      // Before the profile goes: the Main that gave a task must hear that the Bot was removed, and
      // a failure here leaves the Bot in place so the removal can be repeated. The profile is the
      // last to go, so a daemon that stops in between finds the tasks ended and the Bot there.
      await this.options.removal.cancelBotTasks(id);
      await this.options.registry.mutate((bots) => ({
        bots: bots.filter((bot) => bot.id !== id),
        result: null,
      }));
      this.listChanged();
      // A grant or an agent that was being created while the Bot was removed lands before this
      // point or sees the Bot gone; this second pass catches the first kind. The Bot is already
      // gone, so a failure here is logged and not reported as a failed removal.
      // Each step on its own: one that fails must not leave the others undone.
      for (const step of [
        () => this.options.removal.revokeBotGrants(id, removedBy),
        () => this.options.removal.archiveBotAgents(id),
        () => this.options.removal.cancelBotTasks(id),
      ]) {
        try {
          await step();
        } catch (error) {
          this.options.logger.warn(
            { err: error, botId: id },
            "cleanup after removing a Bot failed",
          );
        }
      }
    });
  }

  /** The real path of the directory that holds the Bots of this host (it may not exist yet). */
  async botsDirectory(): Promise<string> {
    const parent = path.join(this.options.homeDir(), BOTS_DIRECTORY_NAME);
    return fs.realpath(parent).catch(() => parent);
  }

  /**
   * Makes `~/alp-bots/<slug>` (or `<slug>-2`, `-3`, ...) and returns the first one that is free
   * both as an id and on disk. A removed Bot's directory stays, so its name is never reused.
   */
  private async claimDirectory(
    slug: string,
    taken: ReadonlySet<string>,
  ): Promise<{ id: string; directory: string }> {
    const parent = path.join(this.options.homeDir(), BOTS_DIRECTORY_NAME);
    await fs.mkdir(parent, { recursive: true });
    for (let attempt = 1; attempt <= 1000; attempt += 1) {
      const id = attempt === 1 ? slug : `${slug}-${attempt}`;
      if (id === DEFAULT_BOT_ID || taken.has(id) || !BOT_ID_PATTERN.test(id)) continue;
      const directory = path.join(parent, id);
      try {
        await fs.mkdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      return { id, directory: await fs.realpath(directory) };
    }
    throw new BotRequestError("Could not find a free directory for the Bot");
  }
}
