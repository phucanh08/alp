import { useEffect, useRef } from "react";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useToast } from "@/contexts/toast-context";
import { subscribeLiveAgentChoice } from "@/composer/agent-mutations";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { getSessionAgentBase, useSessionStore } from "@/stores/session-store";
import { useBotListStore } from "@/stores/bot-list-store";
import {
  catalogModelOf,
  choiceAfterLiveChange,
  choiceOfProfile,
  sameChoice,
  saveBotChoice,
  type BotChoice,
  type BotChoiceClient,
} from "./bot-choice";

function savedChoiceNow(serverId: string, botId: string): BotChoice | null {
  const profile = useBotListStore.getState().byHost[serverId]?.bots.find((bot) => bot.id === botId);
  return choiceOfProfile(profile);
}

/** `thinkingOptionId` of a live agent: "default" and nothing are the same, the model's own level. */
function liveThinking(value: string | null | undefined): string | null {
  return !value || value === "default" ? null : value;
}

/**
 * The model a running agent holds, as a catalog id of its provider. `model` is what was set, and
 * `runtimeInfo.model` what the runtime reports; either may be in another form, and one the catalog
 * does not list is no model.
 */
function agentCatalogModel(
  agent: ReturnType<typeof getSessionAgentBase>,
  entries: ReturnType<typeof useProvidersSnapshot>["entries"],
): string | null {
  if (!agent) return null;
  const catalog = entries?.find((entry) => entry.provider === agent.provider)?.models ?? null;
  return catalogModelOf(agent.model, catalog) ?? catalogModelOf(agent.runtimeInfo?.model, catalog);
}

/**
 * The model, thinking level or provider the user sets in the open chat's controls is the Bot's
 * choice from then on: it is saved in the profile, so the next agent (after `/clear`, or one the
 * daemon opens for a task) starts on it. A change is taken from the controls themselves, not from
 * what the agent reports, which also moves when the runtime fills in a default.
 */
export function useBotLiveChoiceSync(input: {
  serverId: string;
  botId: string;
  agentId: string;
  /** Words for the toast that says the pick could not be saved. */
  choiceNotSaved: string;
}): void {
  const { serverId, botId, agentId, choiceNotSaved } = input;
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const canSave = useHostFeatureAvailability(serverId, "bots") === true;
  const { entries } = useProvidersSnapshot(serverId);
  const latest = useRef({ client, canSave, toast, choiceNotSaved, entries });
  latest.current = { client, canSave, toast, choiceNotSaved, entries };

  useEffect(() => {
    const save = (choice: BotChoice | null) => {
      const { client: current, canSave: allowed, toast: toaster } = latest.current;
      if (!choice || !allowed || !current) return;
      if (sameChoice(choice, savedChoiceNow(serverId, botId))) return;
      saveBotChoice({
        client: current as unknown as BotChoiceClient,
        serverId,
        botId,
        choice,
      }).catch(() => toaster.error(latest.current.choiceNotSaved));
    };
    return subscribeLiveAgentChoice((change) => {
      if (change.serverId !== serverId || change.agentId !== agentId) return;
      const agent = getSessionAgentBase(serverId, agentId);
      save(
        choiceAfterLiveChange(change, {
          agentProvider: agent?.provider ?? null,
          agentModel: agentCatalogModel(agent, latest.current.entries),
          saved: savedChoiceNow(serverId, botId),
        }),
      );
    });
  }, [agentId, botId, serverId]);

  // The provider can change only when the user switches it (the switch goes with their next
  // message); the first value seen is where the agent started, not a change.
  const provider = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.provider ?? null,
  );
  const startedOn = useRef<string | null>(provider);
  useEffect(() => {
    if (!provider || provider === startedOn.current) return;
    const first = startedOn.current === null;
    startedOn.current = provider;
    if (first) return;
    const agent = getSessionAgentBase(serverId, agentId);
    const { client: current, canSave: allowed, toast: toaster } = latest.current;
    if (!allowed || !current || !agent) return;
    // A level belongs to a model: with no model the catalog knows, the provider is saved alone.
    const model = agentCatalogModel(agent, latest.current.entries);
    const choice = {
      provider,
      model,
      thinkingOptionId: model
        ? liveThinking(agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId)
        : null,
    };
    if (sameChoice(choice, savedChoiceNow(serverId, botId))) return;
    saveBotChoice({ client: current as unknown as BotChoiceClient, serverId, botId, choice }).catch(
      () => toaster.error(latest.current.choiceNotSaved),
    );
  }, [agentId, botId, provider, serverId]);
}
