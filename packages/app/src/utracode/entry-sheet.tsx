import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  UtracodeLibraryChange,
  UtracodeAgentDefinition,
  UtracodeGuideDefinition,
} from "@alp/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { SettingsCard, SettingsInput, SettingsSelect } from "@/components/settings";
import { FormTextInput } from "@/components/ui/form-field";
import { Button } from "@/components/ui/button";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { useUtracodeLibrary } from "./use-utracode";

export type EntryKind = "agent" | "guide" | "script";

/** `id: null` is a new entry; `source` is where an existing one was found. */
export interface EditorTarget {
  kind: EntryKind;
  id: string | null;
  source: "repo" | "host" | "bundled" | null;
}

type Library = ReturnType<typeof useUtracodeLibrary>;

type Draft =
  | { kind: "agent"; value: UtracodeAgentDefinition }
  | { kind: "guide"; value: UtracodeGuideDefinition }
  | { kind: "script"; value: { id: string; content: string } };

const EMPTY_AGENT: UtracodeAgentDefinition = {
  id: "",
  name: "",
  notes: "",
  mode: "default",
  tools: [],
  disallowedTools: [],
  systemPrompt: "",
};

function emptyDraft(kind: EntryKind): Draft {
  if (kind === "agent") return { kind, value: EMPTY_AGENT };
  if (kind === "guide") {
    return { kind, value: { id: "", description: "", agent: "worker", team: [], content: "" } };
  }
  return { kind, value: { id: "", content: "" } };
}

const MODES = ["default", "auto", "bypass"] as const;

export function draftToChange(draft: Draft, overwrite: boolean): UtracodeLibraryChange {
  if (draft.kind === "agent") return { op: "save_agent", agent: draft.value, overwrite };
  if (draft.kind === "guide") return { op: "save_guide", guide: draft.value, overwrite };
  return { op: "save_script", script: draft.value, overwrite };
}

export function LibraryEntrySheet(props: {
  target: EditorTarget;
  loadEntry: Library["loadEntry"];
  apply: Library["apply"];
  knownIds: readonly string[];
  onClose: () => void;
}) {
  const { target, loadEntry, apply, onClose } = props;
  const { t } = useTranslation("utracode");
  const isNew = target.id === null;
  const [draft, setDraft] = useState<Draft | null>(isNew ? emptyDraft(target.kind) : null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target.id === null) return;
    let cancelled = false;
    const load = async () => {
      try {
        const entry = await loadEntry(target.kind, target.id as string);
        if (cancelled) return;
        if (entry.agent) setDraft({ kind: "agent", value: entry.agent });
        else if (entry.guide) setDraft({ kind: "guide", value: entry.guide });
        else if (entry.script) setDraft({ kind: "script", value: entry.script });
        else setError(t("editor.loadFailed"));
      } catch {
        if (!cancelled) setError(t("editor.loadFailed"));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [loadEntry, t, target.id, target.kind]);

  // A repo copy is read only from here: saving writes a host copy that overrides it.
  const overwrite = !isNew && target.source === "host";
  const update = useCallback((patch: Record<string, unknown>) => {
    setDraft((current) =>
      current ? ({ ...current, value: { ...current.value, ...patch } } as Draft) : current,
    );
  }, []);

  const save = useCallback(() => {
    if (!draft) return;
    setError(null);
    apply.mutate(draftToChange(draft, overwrite), {
      onSuccess: onClose,
      onError: (e: Error) => setError(e.message || t("editor.saveFailed")),
    });
  }, [apply, draft, onClose, overwrite, t]);

  const remove = useCallback(() => {
    if (target.id === null) return;
    const id = target.id;
    void (async () => {
      const confirmed = await confirmDialog({
        title: t("editor.deleteTitle"),
        message: t("editor.deleteMessage"),
        confirmLabel: t("editor.delete"),
        destructive: true,
      });
      if (!confirmed) return;
      apply.mutate(
        { op: "delete", kind: target.kind, id },
        { onSuccess: onClose, onError: (e: Error) => setError(e.message) },
      );
    })();
  }, [apply, onClose, t, target.id, target.kind]);

  const header = useMemo<SheetHeader>(
    () => ({ title: target.id ?? t(`library.kind.${target.kind}`) }),
    [t, target.id, target.kind],
  );
  const canDelete = target.source === "host";
  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        {canDelete ? (
          <Button variant="secondary" onPress={remove} disabled={apply.isPending}>
            {t("editor.delete")}
          </Button>
        ) : null}
        <Button variant="default" onPress={save} loading={apply.isPending} disabled={!draft}>
          {target.source === "repo" || target.source === "bundled"
            ? t("editor.saveCopy")
            : t("editor.save")}
        </Button>
      </View>
    ),
    [canDelete, remove, apply.isPending, save, draft, target.source, t],
  );

  return (
    <AdaptiveModalSheet header={header} visible onClose={onClose} footer={footer}>
      {draft ? <EntryFields draft={draft} isNew={isNew} onChange={update} /> : null}
      {target.source === "repo" ? (
        <Text style={styles.readOnlyHint}>{t("editor.repoReadOnly")}</Text>
      ) : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </AdaptiveModalSheet>
  );
}

function EntryFields(props: {
  draft: Draft;
  isNew: boolean;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const { draft, isNew, onChange } = props;
  const { t } = useTranslation("utracode");
  const setId = useCallback((id: string) => onChange({ id }), [onChange]);
  const setName = useCallback((name: string) => onChange({ name }), [onChange]);
  const setNotes = useCallback((notes: string) => onChange({ notes }), [onChange]);
  const setDescription = useCallback(
    (description: string) => onChange({ description }),
    [onChange],
  );
  const setAgent = useCallback((agent: string) => onChange({ agent }), [onChange]);
  const setMode = useCallback((mode: string) => onChange({ mode }), [onChange]);
  const setPrompt = useCallback((systemPrompt: string) => onChange({ systemPrompt }), [onChange]);
  const setContent = useCallback((content: string) => onChange({ content }), [onChange]);
  const modeOptions = useMemo(() => MODES.map((m) => ({ value: m, label: m })), []);
  const idRow = isNew ? (
    <SettingsInput
      label={t("editor.id")}
      hint={t("editor.idHint")}
      initialValue={draft.value.id}
      onChangeText={setId}
    />
  ) : null;
  if (draft.kind === "agent") {
    return (
      <>
        <SettingsCard>
          {idRow}
          <SettingsInput
            label={t("editor.name")}
            initialValue={draft.value.name}
            onChangeText={setName}
          />
          <SettingsInput
            label={t("editor.notes")}
            initialValue={draft.value.notes}
            onChangeText={setNotes}
          />
          <SettingsSelect
            label={t("editor.mode")}
            value={draft.value.mode}
            options={modeOptions}
            onValueChange={setMode}
          />
        </SettingsCard>
        <SettingsCard>
          <FormTextInput
            appearance="flush"
            multiline
            inputStyle={styles.promptInput}
            accessibilityLabel={t("editor.prompt")}
            initialValue={draft.value.systemPrompt}
            onChangeText={setPrompt}
          />
        </SettingsCard>
      </>
    );
  }
  if (draft.kind === "guide") {
    return (
      <>
        <SettingsCard>
          {idRow}
          <SettingsInput
            label={t("editor.description")}
            initialValue={draft.value.description}
            onChangeText={setDescription}
          />
          <SettingsInput
            label={t("editor.agent")}
            initialValue={draft.value.agent}
            onChangeText={setAgent}
          />
        </SettingsCard>
        <SettingsCard>
          <FormTextInput
            appearance="flush"
            multiline
            inputStyle={styles.promptInput}
            accessibilityLabel={t("editor.content")}
            initialValue={draft.value.content}
            onChangeText={setContent}
          />
        </SettingsCard>
      </>
    );
  }
  return (
    <>
      {idRow ? <SettingsCard>{idRow}</SettingsCard> : null}
      <SettingsCard>
        <FormTextInput
          appearance="flush"
          multiline
          inputStyle={styles.promptInput}
          accessibilityLabel={t("editor.content")}
          initialValue={draft.value.content}
          onChangeText={setContent}
        />
      </SettingsCard>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  promptInput: { minHeight: 220 },
  readOnlyHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  footer: { flexDirection: "row", gap: theme.spacing[2], justifyContent: "flex-end" },
}));
