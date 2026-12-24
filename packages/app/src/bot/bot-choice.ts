import type { BotProfile } from "@alp/protocol/bots";
import type { ProviderSnapshotEntry } from "@alp/protocol/agent-types";
import { filterSelectableModels } from "@/provider-selection/model-catalog";
import { resolveDefaultModelId } from "@/provider-selection/resolve-agent-form";
import { useBotListStore } from "@/stores/bot-list-store";

/**
 * The provider, model and thinking level a Bot's agents start on: the Bot's profile on its host.
 * The mode is not part of it; see `create-agent-preferences/bot-scope.ts`.
 */
export interface BotChoice {
  provider: string;
  /** Null is the provider's own default model. */
  model: string | null;
  /** Null is the model's own default level. */
  thinkingOptionId: string | null;
}

/** The Bot's saved choice; null while the profile names no provider (the first ready one is used). */
export function choiceOfProfile(profile: BotProfile | null | undefined): BotChoice | null {
  if (!profile?.provider) return null;
  return {
    provider: profile.provider,
    model: profile.model,
    thinkingOptionId: profile.thinkingOptionId ?? null,
  };
}

export function sameChoice(left: BotChoice | null, right: BotChoice | null): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    left.thinkingOptionId === right.thinkingOptionId
  );
}

/** What the composer's form opens on: the saved choice, and no mode (a message's mode is its own). */
export function initialValuesOf(
  choice: BotChoice | null,
): { provider: string; model: string | null; thinkingOptionId: string | null } | undefined {
  if (!choice) return undefined;
  return {
    provider: choice.provider,
    model: choice.model,
    thinkingOptionId: choice.thinkingOptionId,
  };
}

/** A model or level the user set on the running agent, as `subscribeLiveAgentChoice` reports it. */
export interface LiveChange {
  modelId?: string | null;
  thinkingOptionId?: string | null;
}

/** A model as the provider's catalog lists it. */
export interface CatalogModel {
  id: string;
  aliases?: readonly string[];
}

/**
 * The model the running agent reports, as a catalog id. A runtime may report another form of the
 * id (an alias, or a resolved name); one the catalog does not list is not a model the daemon would
 * take, so it is no model at all.
 */
export function catalogModelOf(
  reported: string | null | undefined,
  catalog: readonly CatalogModel[] | null,
): string | null {
  if (!reported || !catalog) return null;
  const found = catalog.find((model) => model.id === reported || model.aliases?.includes(reported));
  return found?.id ?? null;
}

/**
 * The choice to save after the user changed the open chat's model or thinking level: the saved one
 * with that change on top, on the provider the agent runs. A new model drops the old model's level;
 * another provider's model is never carried into this one. A Bot whose profile has no model yet takes
 * the model the agent runs (`agentModel`, already a catalog id) so a level can be saved with it.
 * Null when there is nothing the daemon would accept: the provider is unknown, or a level was set
 * and no model is known to hold it.
 */
export function choiceAfterLiveChange(
  change: LiveChange,
  context: { agentProvider: string | null; agentModel?: string | null; saved: BotChoice | null },
): BotChoice | null {
  const { agentProvider, saved } = context;
  if (!agentProvider) return null;
  const same = saved?.provider === agentProvider ? saved : null;
  let model: string | null;
  if (change.modelId !== undefined) model = change.modelId;
  else model = same?.model ?? context.agentModel ?? null;
  let thinking: string | null;
  if (change.thinkingOptionId !== undefined) {
    thinking = change.thinkingOptionId === "default" ? null : change.thinkingOptionId;
  } else {
    thinking = change.modelId !== undefined ? null : (same?.thinkingOptionId ?? null);
  }
  // The default model has no level of its own to keep; a level with no known model cannot be saved.
  if (model === null && thinking !== null) {
    return change.modelId === null
      ? { provider: agentProvider, model, thinkingOptionId: null }
      : null;
  }
  return { provider: agentProvider, model, thinkingOptionId: thinking };
}

/**
 * The choice the composer's form should save now, or null. Nothing is saved before the user touched
 * a control (the form fills its defaults by itself), on a host that keeps no profiles, while the
 * models are still loading, for a choice the profile already has, or for one already tried: a host
 * that keeps no thinking level answers with a profile that still differs, and asking again would not
 * change that.
 */
export function choiceToSave(input: {
  touched: boolean;
  canSave: boolean;
  loading: boolean;
  form: BotChoice | null;
  saved: BotChoice | null;
  lastTried: BotChoice | null;
}): BotChoice | null {
  const { form } = input;
  if (!input.touched || !input.canSave || input.loading || !form) return null;
  if (sameChoice(form, input.saved) || sameChoice(form, input.lastTried)) return null;
  return form;
}

/** What the daemon client needs to save one choice. */
export interface BotChoiceClient {
  updateBot(options: {
    id: string;
    provider: string;
    model: string | null;
    thinkingOptionId: string | null;
  }): Promise<BotProfile>;
}

const saves = new Map<string, Promise<unknown>>();

/**
 * Saves the choice in the Bot's profile and puts the daemon's answer in the list, so every screen
 * that reads the profile sees it before the next list read. Saves of one Bot go one after another,
 * in the order they were asked, so the profile ends on the last pick.
 */
export function saveBotChoice(input: {
  client: BotChoiceClient;
  serverId: string;
  botId: string;
  choice: BotChoice;
}): Promise<BotProfile> {
  const key = `${input.serverId}\0${input.botId}`;
  const previous = saves.get(key) ?? Promise.resolve();
  const run = previous.then(async () => {
    const bot = await input.client.updateBot({
      id: input.botId,
      provider: input.choice.provider,
      model: input.choice.model,
      thinkingOptionId: input.choice.thinkingOptionId,
    });
    useBotListStore.getState().upsertBot(input.serverId, bot);
    return bot;
  });
  saves.set(
    key,
    run.catch(() => undefined),
  );
  return run;
}

/**
 * The form's opening values with the provider's default model when they name a provider and no
 * model. The form fills a model from remembered choices only, and a Bot has none, so it would open
 * with no model selected: the picker would show the default, but the thinking level and the
 * options that belong to a model would be missing until the user picked one. Nothing is saved by
 * this; the profile keeps no model until the user touches a control.
 */
export function withDefaultModel<
  T extends { provider: string; model?: string | null; thinkingOptionId?: string | null },
>(values: T | undefined, entries: readonly ProviderSnapshotEntry[] | undefined): T | undefined {
  if (!values || values.model) return values;
  const entry = entries?.find((candidate) => candidate.provider === values.provider);
  const id = resolveDefaultModelId(filterSelectableModels(entry?.models ?? null));
  return id ? { ...values, model: id } : values;
}
