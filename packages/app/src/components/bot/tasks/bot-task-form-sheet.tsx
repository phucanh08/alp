import { BOT_TASK_TEXT_MAX_LENGTH, BOT_TASK_TITLE_MAX_LENGTH } from "@alp/protocol/bot-tasks";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import {
  botTaskDraftChanged,
  botTaskDraftIsValid,
  editVoidsQuestion,
  normalizeBotTaskDraft,
  validateBotTaskDraft,
  type BotTaskDraft,
} from "@/bot/bot-task-form";
import { BotTaskAddedEarlierError } from "@/bot/use-bot-tasks";
import type { BotTasksCopy } from "@/bot/bot-tasks-copy";

const DESCRIPTION_LINES = 4;

/** Which task the form edits; `null` adds a new one. */
export interface BotTaskFormTarget {
  number: number;
  title: string;
  description: string;
  status: string;
}

/**
 * Add or edit a task: a title and an optional description. The sheet mounts fresh for each open,
 * so an edit never starts from the last add. A refused save keeps what was typed and says why.
 */
export function BotTaskFormSheet({
  copy,
  target,
  onClose,
  onSubmit,
}: {
  copy: BotTasksCopy;
  target: BotTaskFormTarget | null;
  onClose: () => void;
  onSubmit: (draft: BotTaskDraft) => Promise<void>;
}): ReactElement {
  const [draft, setDraft] = useState<BotTaskDraft>(() => ({
    title: target?.title ?? "",
    description: target?.description ?? "",
  }));
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const titleRef = useRef<EditingTextInputHandle>(null);

  const errors = validateBotTaskDraft(draft);
  const valid = botTaskDraftIsValid(errors);
  const changed = target ? botTaskDraftChanged(draft, target) : true;

  const setTitle = useCallback(
    (title: string) => setDraft((current) => ({ ...current, title })),
    [],
  );
  const setDescription = useCallback(
    (description: string) => setDraft((current) => ({ ...current, description })),
    [],
  );

  // While a save is out, closing would leave it to finish under whatever opens next.
  const requestClose = useCallback(() => {
    if (!pendingRef.current) onClose();
  }, [onClose]);

  const submit = useCallback(async () => {
    if (pendingRef.current) return;
    setTouched(true);
    if (!valid || !changed) return;
    pendingRef.current = true;
    setPending(true);
    setFailure(null);
    try {
      await onSubmit(normalizeBotTaskDraft(draft));
      onClose();
    } catch (error) {
      setFailure(
        error instanceof BotTaskAddedEarlierError
          ? copy.form.addedEarlier
          : copy.form.failed(error instanceof Error ? error.message : String(error)),
      );
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [changed, copy.form, draft, onClose, onSubmit, valid]);
  const handleSubmit = useCallback(() => void submit(), [submit]);

  const header = useMemo<SheetHeader>(
    () => ({ title: target ? copy.form.editTitle(target.number) : copy.form.addTitle }),
    [copy.form, target],
  );
  let titleError: string | null = null;
  if (touched && errors.title === "empty") titleError = copy.form.titleEmpty;
  else if (errors.title === "too_long") {
    titleError = copy.form.titleTooLong(BOT_TASK_TITLE_MAX_LENGTH);
  }
  const descriptionError =
    errors.description === "too_long"
      ? copy.form.descriptionTooLong(BOT_TASK_TEXT_MAX_LENGTH)
      : null;

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          variant="secondary"
          onPress={requestClose}
          disabled={pending}
          testID="bot-task-form-cancel"
        >
          {copy.form.cancel}
        </Button>
        <Button
          onPress={handleSubmit}
          loading={pending}
          disabled={pending || (touched && (!valid || !changed))}
          testID="bot-task-form-submit"
        >
          {target ? copy.form.save : copy.form.add}
        </Button>
      </View>
    ),
    [changed, copy.form, handleSubmit, pending, requestClose, target, touched, valid],
  );

  return (
    <AdaptiveModalSheet
      visible
      onClose={requestClose}
      header={header}
      footer={footer}
      testID="bot-task-form"
    >
      <View style={styles.body}>
        <Field label={copy.form.titleLabel} error={titleError} testID="bot-task-form-title-field">
          <FormTextInput
            ref={titleRef}
            initialValue={draft.title}
            onChangeText={setTitle}
            placeholder={copy.form.titlePlaceholder}
            autoFocus
            returnKeyType="next"
            editable={!pending}
            testID="bot-task-form-title"
          />
        </Field>
        <Field
          label={copy.form.descriptionLabel}
          error={descriptionError}
          testID="bot-task-form-description-field"
        >
          <FormTextInput
            initialValue={draft.description}
            onChangeText={setDescription}
            placeholder={copy.form.descriptionPlaceholder}
            multiline
            numberOfLines={DESCRIPTION_LINES}
            editable={!pending}
            testID="bot-task-form-description"
          />
        </Field>
        {target && editVoidsQuestion(target) ? (
          <Text style={styles.note} testID="bot-task-form-voids-question">
            {copy.form.voidsQuestion}
          </Text>
        ) : null}
        {failure ? (
          <Text style={styles.failure} testID="bot-task-form-error">
            {failure}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[3] },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
  failure: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
