import { useCallback, useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { BotTask } from "@alp/protocol/bot-tasks";
import { AppearanceText as Text } from "@/appearance/text";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import type { BotTasksCopy } from "@/bot/bot-tasks-copy";
import { describeTaskNote, taskAcceptsReply } from "@/bot/bot-task-view";

function Section({
  title,
  children,
  testID,
}: {
  title: string;
  children: string;
  testID: string;
}): ReactElement {
  return (
    <View style={styles.section} testID={testID}>
      <Text style={styles.label}>{title}</Text>
      <Text style={styles.value} selectable>
        {children}
      </Text>
    </View>
  );
}

/**
 * What a task says: its description, the question the Bot asked, the result or the error, and the
 * user's answers. A waiting task offers the chat reply when there is a chat to answer in.
 */
export function BotTaskDetailSheet({
  copy,
  task,
  author,
  canReplyInChat,
  onReply,
  onClose,
}: {
  copy: BotTasksCopy;
  task: BotTask;
  author: string;
  canReplyInChat: boolean;
  onReply: (task: BotTask) => void;
  onClose: () => void;
}): ReactElement {
  const header = useMemo<SheetHeader>(
    () => ({ title: task.title, subtitle: copy.rowMeta(task.number, author) }),
    [author, copy, task.number, task.title],
  );
  const handleReply = useCallback(() => onReply(task), [onReply, task]);
  const note = describeTaskNote(task, copy.reasons);
  const answers = task.replies.map((reply) => reply.text).join("\n\n");
  return (
    <AdaptiveModalSheet visible onClose={onClose} header={header} testID="bot-task-detail">
      <View style={styles.body}>
        {task.description ? (
          <Section title={copy.detail.description} testID="bot-task-detail-description">
            {task.description}
          </Section>
        ) : null}
        {task.waitingReason && note ? (
          <Section title={copy.detail.why} testID="bot-task-detail-why">
            {note}
          </Section>
        ) : null}
        {task.question ? (
          <Section title={copy.detail.question} testID="bot-task-detail-question">
            {task.question}
          </Section>
        ) : null}
        {answers ? (
          <Section title={copy.detail.replies} testID="bot-task-detail-replies">
            {answers}
          </Section>
        ) : null}
        {task.result ? (
          <Section title={copy.detail.result} testID="bot-task-detail-result">
            {task.result}
          </Section>
        ) : null}
        {task.error ? (
          <Section title={copy.detail.error} testID="bot-task-detail-error">
            {task.error}
          </Section>
        ) : null}
        <View style={styles.actions}>
          {taskAcceptsReply(task) && canReplyInChat ? (
            <Button onPress={handleReply} testID="bot-task-detail-reply">
              {copy.detail.replyInChat}
            </Button>
          ) : null}
          <Button variant="secondary" onPress={onClose} testID="bot-task-detail-close">
            {copy.detail.close}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[3] },
  section: { gap: theme.spacing[1] },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  value: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
