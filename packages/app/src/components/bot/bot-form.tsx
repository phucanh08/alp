import type { AgentProvider } from "@alp/protocol/agent-types";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import {
  SettingsCard,
  SettingsCollapsibleRow,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { SelectFieldTrigger } from "@/components/ui/select-field";
import { describeNameError } from "@/bot/bot-conversation";
import type { BotCopy } from "@/bot/bot-copy";
import {
  openBotForm,
  type BotFormModel,
  type BotFormSeed,
  type BotFormSubmission,
} from "@/bot/bot-form-model";
import type { BotProjectChoice } from "@/bot/bot-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { BOT_SPECIALTY_MAX_LENGTH } from "@alp/protocol/bots";

type ManageCopy = BotCopy["manage"];

const SPECIALTY_LINES = 3;

const ProjectSwitchRow = memo(function ProjectSwitchRow({
  choice,
  selected,
  onToggle,
}: {
  choice: BotProjectChoice;
  selected: boolean;
  onToggle: (path: string) => void;
}): ReactElement {
  const handleChange = useCallback(() => onToggle(choice.path), [choice.path, onToggle]);
  return (
    <SettingsSwitch
      label={choice.name}
      hint={choice.path}
      value={selected}
      onValueChange={handleChange}
      testID={`bot-form-project-${choice.name}`}
    />
  );
});

function ModelRow({
  model,
  serverId,
  copy,
  provider,
  modelId,
  modelLabel,
  disabled,
}: {
  model: BotFormModel;
  serverId: string;
  copy: ManageCopy;
  provider: string | null;
  modelId: string | null;
  modelLabel: string | null;
  disabled: boolean;
}): ReactElement {
  const { entries, isLoading, isFetching } = useProvidersSnapshot(serverId, { cwd: null });
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(entries, { selectedProvider: provider }),
    [entries, provider],
  );

  // The seeded model only has ids until the catalog answers; then it gets its name, once.
  useEffect(() => {
    if (!provider || !modelId) return;
    const label = entries
      ?.find((entry) => entry.provider === provider)
      ?.models?.find((candidate) => candidate.id === modelId)?.label;
    if (label) model.applyModelLabel(label);
  }, [entries, model, modelId, provider]);

  const handleSelect = useCallback(
    (nextProvider: AgentProvider, nextModel: string) => {
      const entry = entries?.find((candidate) => candidate.provider === nextProvider);
      const label = entry?.models?.find((candidate) => candidate.id === nextModel)?.label;
      model.setModel(nextProvider, nextModel, label ?? nextModel);
    },
    [entries, model],
  );
  const renderTrigger = useCallback(
    ({
      disabled: triggerDisabled,
      isOpen,
      hovered,
      pressed,
    }: {
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
    }): ReactNode => (
      <SelectFieldTrigger
        label={modelLabel ?? copy.modelDefault}
        isPlaceholder={!provider}
        placeholder={copy.modelChoose}
        disabled={triggerDisabled}
        active={hovered || pressed || isOpen}
        testID="bot-form-model-trigger"
      />
    ),
    [copy.modelChoose, copy.modelDefault, modelLabel, provider],
  );
  const handleClear = useCallback(() => model.clearModel(), [model]);

  return (
    <SettingsRow label={copy.modelLabel} controlLayout="fill" testID="bot-form-model">
      <View style={styles.modelControl}>
        <View style={styles.modelTrigger}>
          <CombinedModelSelector
            providers={providers}
            selectedProvider={provider ?? ""}
            selectedModel={modelId ?? ""}
            onSelect={handleSelect}
            isLoading={isLoading || isFetching}
            renderTrigger={renderTrigger}
            triggerFill
            serverId={serverId}
            disabled={disabled}
          />
        </View>
        {provider ? (
          <Button
            variant="ghost"
            size="sm"
            onPress={handleClear}
            disabled={disabled}
            testID="bot-form-model-default"
          >
            {copy.useDefaultModel}
          </Button>
        ) : null}
      </View>
    </SettingsRow>
  );
}

/**
 * The form that creates or edits one Bot, below the list on the Settings page. It is opened fresh
 * for each Bot (the caller keys it by Bot), builds its model once, and only sends what changed to
 * the Bot it was opened for, so a save that lands after the user moved on cannot touch another Bot.
 */
export function BotForm({
  seed,
  serverId,
  copy,
  extraError,
  projectChoices,
  canRemove,
  removing,
  onSubmit,
  onRemove,
  onCancel,
}: {
  seed: BotFormSeed;
  serverId: string;
  copy: BotCopy;
  /** A failure the caller met on this form's behalf, such as a Bot that could not be removed. */
  extraError: string | null;
  projectChoices: readonly BotProjectChoice[];
  canRemove: boolean;
  removing: boolean;
  /** Resolves with the host's refusal, or null once saved. */
  onSubmit: (submission: BotFormSubmission) => Promise<string | null>;
  onRemove: () => void;
  onCancel: () => void;
}): ReactElement {
  const manage = copy.manage;
  const [model] = useState(() => openBotForm(seed));
  useEffect(() => () => model.close(), [model]);
  // The inputs own the text while the user types; they start from what the form opened with.
  const [opened] = useState(() => model.getState());
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const busy = state.isSubmitting || removing;

  const handleSave = useCallback(async () => {
    const submission = model.submission();
    if (!submission || !model.beginSubmit()) return;
    model.finishSubmit(await onSubmit(submission));
  }, [model, onSubmit]);
  const handleSavePress = useCallback(() => void handleSave(), [handleSave]);
  const handleToggleProject = useCallback((path: string) => model.toggleProject(path), [model]);
  const handleName = useCallback((text: string) => model.setName(text), [model]);
  const handleIcon = useCallback((text: string) => model.setIcon(text), [model]);
  const handleSpecialty = useCallback((text: string) => model.setSpecialty(text), [model]);

  const nameHint = useMemo(() => {
    if (!state.nameProblem) return undefined;
    return describeNameError(copy, { ok: false, reason: state.nameProblem });
  }, [copy, state.nameProblem]);
  const title =
    seed.mode === "edit" ? manage.editTitle(seed.bot.name ?? copy.title) : manage.createTitle;
  const selected = useMemo(() => new Set(state.projects), [state.projects]);
  let saveLabel = seed.mode === "create" ? manage.add : manage.save;
  if (state.isSubmitting) saveLabel = manage.saving;

  return (
    <SettingsSection title={title} testID="bot-form">
      <SettingsCard>
        <SettingsInput
          label={copy.nameLabel}
          hint={nameHint}
          hintStatus={nameHint ? "error" : undefined}
          initialValue={opened.name}
          placeholder={seed.mode === "create" ? manage.newNamePlaceholder : copy.namePlaceholder}
          onChangeText={handleName}
          disabled={busy}
          testID="bot-form-name"
        />
        <SettingsInput
          label={copy.iconLabel}
          hint={state.iconInvalid ? copy.iconInvalid : undefined}
          hintStatus={state.iconInvalid ? "error" : undefined}
          initialValue={opened.icon}
          placeholder={copy.iconPlaceholder}
          onChangeText={handleIcon}
          disabled={busy}
          testID="bot-form-icon"
        />
        <SettingsRow
          label={manage.specialtyLabel}
          hint={
            state.specialtyTooLong
              ? manage.specialtyTooLong(BOT_SPECIALTY_MAX_LENGTH)
              : manage.specialtyHint
          }
          hintStatus={state.specialtyTooLong ? "error" : undefined}
          controlLayout="fill"
          testID="bot-form-specialty"
        >
          <FormTextInput
            initialValue={opened.specialty}
            onChangeText={handleSpecialty}
            placeholder={manage.specialtyPlaceholder}
            multiline
            numberOfLines={SPECIALTY_LINES}
            editable={!busy}
            accessibilityLabel={manage.specialtyLabel}
          />
        </SettingsRow>
        <SettingsCollapsibleRow
          label={manage.projectsLabel}
          summary={manage.projectsSummary(state.projects.length)}
          testID="bot-form-projects"
        >
          {projectChoices.length === 0 ? (
            <SettingsRow label={manage.noProjects} />
          ) : (
            projectChoices.map((choice) => (
              <ProjectSwitchRow
                key={choice.path}
                choice={choice}
                selected={selected.has(choice.path)}
                onToggle={handleToggleProject}
              />
            ))
          )}
        </SettingsCollapsibleRow>
        <ModelRow
          model={model}
          serverId={serverId}
          copy={manage}
          provider={state.provider}
          modelId={state.model}
          modelLabel={state.modelLabel}
          disabled={busy}
        />
      </SettingsCard>
      {state.submitError || extraError ? (
        <Text style={styles.error} testID="bot-form-error">
          {state.submitError ?? extraError}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {canRemove ? (
          <Button variant="destructive" onPress={onRemove} disabled={busy} testID="bot-form-remove">
            {manage.remove}
          </Button>
        ) : null}
        <View style={styles.spacer} />
        <Button variant="secondary" onPress={onCancel} disabled={busy} testID="bot-form-cancel">
          {manage.cancel}
        </Button>
        <Button
          variant="default"
          onPress={handleSavePress}
          disabled={!state.canSubmit}
          testID="bot-form-save"
        >
          {saveLabel}
        </Button>
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  modelControl: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  modelTrigger: { flex: 1, minWidth: 0 },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginTop: theme.spacing[3],
  },
  spacer: { flex: 1 },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
