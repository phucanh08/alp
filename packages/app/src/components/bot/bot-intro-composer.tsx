import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { BotProfile } from "@alp/protocol/bots";
import type { ComposerAttachment } from "@/attachments/types";
import { pickReadyProvider } from "@alp/protocol/bot-agent-launch";
import { Composer } from "@/composer";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import type { MessagePayload } from "@/composer/types";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import { useToast } from "@/contexts/toast-context";
import { BotPreferencesScope } from "@/components/bot/bot-preferences-scope";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import {
  choiceOfProfile,
  choiceToSave,
  withDefaultModel,
  saveBotChoice,
  type BotChoice,
  type BotChoiceClient,
} from "@/bot/bot-choice";
import type { BotStartChoice } from "@/bot/start-bot-agent";
import { subscribeBotInputFocus } from "@/bot/bot-focus";
import { introDraftKey, useFormInitialValues, useSaveTracker } from "@/bot/use-intro-choice";

/** What the intro hands the screen when the user sends. */
export interface BotIntroSend {
  text: string;
  attachments: ComposerAttachment[];
  choice: BotStartChoice;
}

export interface BotIntroControls {
  /** Sends what is in the box again, as the Retry button of a notice asks. */
  retry: () => void;
}

export interface BotIntroComposerProps {
  serverId: string;
  botId: string;
  /** The Bot's profile on that host; null on a host that does not keep profiles. */
  profile: BotProfile | null;
  /** The Bot's directory when it is known; the provider's catalog may differ by directory. */
  cwd: string;
  placeholder: string;
  busy: boolean;
  /** Resolves true when the message did not go and what the user wrote must stay in the box. */
  onSend: (input: BotIntroSend) => Promise<boolean>;
  /** True while there are words or attachments in the box, or a send is out. */
  onPending: (pending: boolean) => void;
  onReady: (controls: BotIntroControls) => void;
  /** Words for the toast that says the pick could not be saved. */
  choiceNotSaved: string;
}

/**
 * The first message's box of a Bot: the chat's own composer, so the model, thinking level, mode and
 * option controls are there from the first message. Its choices of provider, model and thinking
 * level are the Bot's profile (saved as they change); its mode is for this message only; its
 * remembered values never mix with the chat's (`create-agent-preferences/bot-scope.ts`).
 */
export function BotIntroComposer(props: BotIntroComposerProps): ReactElement {
  return (
    <BotPreferencesScope serverId={props.serverId} botId={props.botId}>
      <IntroComposerBody key={`${props.serverId}:${props.botId}`} {...props} />
    </BotPreferencesScope>
  );
}

function choiceOfForm(state: {
  selectedProvider: string | null;
  effectiveModelId: string;
  effectiveThinkingOptionId: string;
}): BotChoice | null {
  if (!state.selectedProvider || !state.effectiveModelId) return null;
  return {
    provider: state.selectedProvider,
    model: state.effectiveModelId,
    thinkingOptionId: state.effectiveThinkingOptionId || null,
  };
}

/**
 * The first provider the host reports ready, for a Bot whose profile names none: the one an agent
 * opens on without a pick (the app's old rule and the daemon's). It is taken once, so a provider
 * that becomes ready later does not move the form under a pick the user made.
 */
function useReadyProviderOnce(
  entries: ReturnType<typeof useProvidersSnapshot>["entries"],
  wanted: boolean,
): string | null {
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (picked || !wanted || !entries) return;
    const ready = pickReadyProvider(entries);
    if (ready) setPicked(ready);
  }, [entries, picked, wanted]);
  return picked;
}

interface OpeningValues {
  provider: string;
  model?: string | null;
  thinkingOptionId?: string | null;
}

/**
 * The values with the provider's default model when they name a provider and no model (see
 * `withDefaultModel`), taken once the catalog has it and kept: a catalog that refreshes must not
 * reopen the form under a pick the user made.
 */
function useWithDefaultModelOnce(
  values: OpeningValues | undefined,
  entries: ReturnType<typeof useProvidersSnapshot>["entries"],
): OpeningValues | undefined {
  const [filled, setFilled] = useState<{ provider: string; model: string } | null>(null);
  const provider = values?.provider;
  const hasModel = Boolean(values?.model);
  useEffect(() => {
    if (!provider || hasModel || filled?.provider === provider) return;
    const withModel = withDefaultModel<OpeningValues>({ provider }, entries);
    if (withModel?.model) setFilled({ provider, model: withModel.model });
  }, [entries, filled?.provider, hasModel, provider]);
  return useMemo(() => {
    if (!values || values.model) return values;
    return filled?.provider === values.provider ? { ...values, model: filled.model } : values;
  }, [filled, values]);
}

function IntroComposerBody({
  serverId,
  botId,
  profile,
  cwd,
  placeholder,
  busy,
  onSend,
  onPending,
  onReady,
  choiceNotSaved,
}: BotIntroComposerProps): ReactElement {
  const toast = useToast();
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const canSave = useHostFeatureAvailability(serverId, "bots") === true;
  const savedChoice = choiceOfProfile(profile);
  const tracker = useSaveTracker();
  const { entries } = useProvidersSnapshot(serverId, { cwd });
  const readyProvider = useReadyProviderOnce(entries, savedChoice === null);
  const opening = useFormInitialValues(savedChoice, tracker, readyProvider);
  const initialValues = useWithDefaultModelOnce(opening, entries);
  const draftKey = useMemo(() => introDraftKey(botId), [botId]);
  const draft = useAgentInputDraft({
    draftKey,
    composer: {
      initialServerId: serverId,
      ...(initialValues ? { initialValues } : {}),
      isVisible: true,
      lockedWorkingDir: cwd || undefined,
      context: "draft",
    },
  });
  const state = draft.composerState;
  if (!state) throw new Error("The Bot's first message needs the composer's form");

  const text = useSyncExternalStore(
    draft.textSource.subscribe,
    draft.textSource.getSnapshot,
    draft.textSource.getSnapshot,
  );
  const pending = busy || text.trim().length > 0 || draft.attachments.length > 0;
  useEffect(() => {
    onPending(pending);
  }, [onPending, pending]);
  useEffect(() => () => onPending(false), [onPending]);

  // The choice the form holds, read when the user sends, not when the callback was made.
  const latest = useRef({ state, draft });
  latest.current = { state, draft };

  const send = useCallback(
    async (message: string, attachments: ComposerAttachment[]): Promise<boolean> => {
      const form = latest.current.state;
      const provider = form.selectedProvider;
      if (!provider) {
        throw new Error(t("workspaceSetup.errors.selectModel"));
      }
      return await onSend({
        text: message,
        attachments,
        choice: {
          provider,
          model: form.effectiveModelId || null,
          thinkingOptionId: form.effectiveThinkingOptionId || null,
          modeId: form.effectiveModeId || null,
          providerOptions: form.providerOptions ?? {},
        },
      });
    },
    [onSend, t],
  );

  const handleSubmit = useCallback(
    async (payload: MessagePayload) => {
      const message = payload.text.trim();
      const kept = await send(message, payload.attachments);
      if (!kept) return;
      // The composer cleared the box when it sent; the words come back, and as the box now has a
      // newer revision than the one it sent, it does not clear them again.
      latest.current.draft.replaceText(message);
      latest.current.draft.setAttachments(
        composerWorkspaceAttachment.userAttachmentsOnly(payload.attachments),
      );
    },
    [send],
  );

  const retry = useCallback(() => {
    const current = latest.current.draft;
    const message = current.textSource.getSnapshot().trim();
    if (!message && current.attachments.length === 0) return;
    void (async () => {
      const kept = await send(message, current.attachments);
      if (!kept) current.clear("sent");
    })();
  }, [send]);
  useEffect(() => {
    onReady({ retry });
  }, [onReady, retry]);

  // "Message the Bot" in the Việc column asks for the cursor here: the first message opens the Bot.
  const focusInput = useRef<(() => void) | null>(null);
  const handleFocusInput = useCallback((focus: () => void) => {
    focusInput.current = focus;
  }, []);
  useEffect(() => subscribeBotInputFocus(() => focusInput.current?.()), []);

  // Every pick in the controls is saved in the Bot's profile; a pick the form made for itself while
  // it resolved its defaults is not (nothing is saved until the user touches a control).
  const [touches, setTouches] = useState(0);
  const touch = useCallback(() => setTouches((count) => count + 1), []);
  const lastTried = useRef<BotChoice | null>(null);
  const formChoice = choiceOfForm(state);
  const formProvider = formChoice?.provider;
  const formModel = formChoice?.model;
  const formThinking = formChoice?.thinkingOptionId;
  const isLoadingModels = state.isModelLoading;
  useEffect(() => {
    const form =
      formProvider && formModel
        ? { provider: formProvider, model: formModel, thinkingOptionId: formThinking ?? null }
        : null;
    const choice = choiceToSave({
      touched: touches > 0,
      canSave: canSave && client !== null,
      loading: isLoadingModels,
      form,
      saved: savedChoice,
      lastTried: lastTried.current,
    });
    if (!choice || !client) return;
    lastTried.current = choice;
    tracker.begin(choice);
    saveBotChoice({ client: client as unknown as BotChoiceClient, serverId, botId, choice })
      .catch(() => toast.error(choiceNotSaved))
      .finally(tracker.end);
  }, [
    botId,
    canSave,
    choiceNotSaved,
    client,
    formModel,
    formProvider,
    formThinking,
    isLoadingModels,
    savedChoice,
    serverId,
    toast,
    touches,
    tracker,
  ]);

  const controls = useMemo<DraftAgentControlsProps>(() => {
    const base = state.agentControls;
    return {
      ...base,
      onSelectModel: (modelId) => {
        base.onSelectModel(modelId);
        touch();
      },
      onSelectProviderAndModel: (provider, modelId) => {
        const accepted = base.onSelectProviderAndModel(provider, modelId);
        if (accepted) touch();
        return accepted;
      },
      onSelectThinkingOption: (thinkingOptionId) => {
        base.onSelectThinkingOption(thinkingOptionId);
        touch();
      },
      onApplyAgentProfile: (profileToApply) => {
        base.onApplyAgentProfile(profileToApply);
        touch();
      },
      onDropdownClose: () => focusInput.current?.(),
      disabled: busy,
    };
  }, [busy, state.agentControls, touch]);

  // Nothing to clear or leave before the first message: the command is taken and does nothing.
  const handleClientCommand = useCallback(async () => undefined, []);

  return (
    <View style={styles.wrapper} testID="bot-intro-composer">
      <Composer
        agentId={`bot-intro-${botId}`}
        serverId={serverId}
        isPaneFocused
        onSubmitMessage={handleSubmit}
        onClientSlashCommand={handleClientCommand}
        isSubmitLoading={busy}
        blurOnSubmit={false}
        textSource={draft.textSource}
        onChangeText={draft.editText}
        textReplacement={draft.textReplacement}
        attachments={draft.attachments}
        onChangeAttachments={draft.setAttachments}
        cwd={state.workingDir}
        getDraftRevision={draft.getRevision}
        clearDraft={draft.clear}
        autoFocus={!busy}
        autoFocusKey={String(draft.attachmentFocusRequestId)}
        onFocusInput={handleFocusInput}
        commandDraft={state.commandDraft}
        agentControls={controls}
        placeholder={placeholder}
        submitButtonTestID="bot-send"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { width: "100%", flexShrink: 1 },
});
