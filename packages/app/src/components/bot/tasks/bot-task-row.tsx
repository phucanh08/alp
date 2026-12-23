import { memo, useCallback, useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import MoreHorizontal from "lucide-react-native/icons/ellipsis";
import { AppearanceText as Text } from "@/appearance/text";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { BotTasksCopy } from "@/bot/bot-tasks-copy";
import {
  taskAcceptsReply,
  taskCanCancel,
  taskCanEdit,
  taskCanMoveFirst,
  taskCanRetry,
  type BotTaskRow,
  type BotTaskRowState,
} from "@/bot/bot-task-view";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { BotTask } from "@alp/protocol/bot-tasks";

const MENU_TRIGGER_SIZE = 28;
const ThemedMore = withUnistyles(MoreHorizontal);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** What the menu of a row offers; each is false where the daemon would refuse it. */
export interface BotTaskRowActions {
  details: boolean;
  edit: boolean;
  first: boolean;
  cancel: boolean;
  retry: boolean;
}

export interface BotTaskRowHandlers {
  onPress: (task: BotTask) => void;
  onDetails: (task: BotTask) => void;
  onEdit: (task: BotTask) => void;
  onFirst: (task: BotTask) => void;
  onCancel: (task: BotTask) => void;
  onRetry: (task: BotTask) => void;
}

function statusLabel(copy: BotTasksCopy, state: BotTaskRowState): string {
  switch (state) {
    case "waiting":
      return copy.status.waiting;
    case "permission":
      return copy.status.permission;
    case "failed":
      return copy.status.failed;
    case "running":
      return copy.status.running;
    case "next":
      return copy.status.next;
    case "queued":
      return copy.status.queued;
    case "cancelled":
      return copy.status.cancelled;
    case "done":
      return copy.status.done;
  }
}

function statusStyle(state: BotTaskRowState) {
  if (state === "waiting" || state === "permission") return styles.statusWaiting;
  if (state === "failed") return styles.statusFailed;
  if (state === "running" || state === "next") return styles.statusActive;
  return styles.statusMuted;
}

function TaskMenu({
  task,
  copy,
  actions,
  handlers,
}: {
  task: BotTask;
  copy: BotTasksCopy;
  actions: BotTaskRowActions;
  handlers: BotTaskRowHandlers;
}): ReactElement | null {
  const { onDetails, onEdit, onFirst, onCancel, onRetry } = handlers;
  const handleDetails = useCallback(() => onDetails(task), [onDetails, task]);
  const handleEdit = useCallback(() => onEdit(task), [onEdit, task]);
  const handleFirst = useCallback(() => onFirst(task), [onFirst, task]);
  const handleCancel = useCallback(() => onCancel(task), [onCancel, task]);
  const handleRetry = useCallback(() => onRetry(task), [onRetry, task]);
  if (!(actions.details || actions.edit || actions.first || actions.cancel || actions.retry)) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        style={styles.menuTrigger}
        accessibilityRole="button"
        accessibilityLabel={copy.actions.menu(`#${task.number} ${task.title}`)}
        hitSlop={8}
        testID={`bot-task-menu-${task.number}`}
      >
        <ThemedMore size={ICON_SIZE.md} uniProps={mutedMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        minWidth={160}
        testID={`bot-task-menu-content-${task.number}`}
      >
        {actions.details ? (
          <DropdownMenuItem
            onSelect={handleDetails}
            testID={`bot-task-action-details-${task.number}`}
          >
            {copy.actions.details}
          </DropdownMenuItem>
        ) : null}
        {actions.edit ? (
          <DropdownMenuItem onSelect={handleEdit} testID={`bot-task-action-edit-${task.number}`}>
            {copy.actions.edit}
          </DropdownMenuItem>
        ) : null}
        {actions.first ? (
          <DropdownMenuItem onSelect={handleFirst} testID={`bot-task-action-first-${task.number}`}>
            {copy.actions.first}
          </DropdownMenuItem>
        ) : null}
        {actions.retry ? (
          <DropdownMenuItem onSelect={handleRetry} testID={`bot-task-action-retry-${task.number}`}>
            {copy.actions.retry}
          </DropdownMenuItem>
        ) : null}
        {actions.cancel ? (
          <DropdownMenuItem
            onSelect={handleCancel}
            testID={`bot-task-action-cancel-${task.number}`}
          >
            {copy.actions.cancel}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One task: its title, who gave it and its state, with a menu of what the user can do to it. The
 * row presses and the menu trigger are siblings, so a tap on the menu never opens the row.
 */
export const BotTaskRowView = memo(function BotTaskRowView({
  row,
  copy,
  author,
  note,
  tasks,
  handlers,
}: {
  row: BotTaskRow;
  copy: BotTasksCopy;
  author: string;
  note: string | null;
  /** Every task of the host, to know whether this one can still jump the queue. */
  tasks: readonly BotTask[];
  handlers: BotTaskRowHandlers;
}): ReactElement {
  const { task, state } = row;
  const actions = useMemo<BotTaskRowActions>(
    () => ({
      // A waiting row opens the chat reply when pressed, so its details live in the menu.
      details: taskAcceptsReply(task),
      edit: taskCanEdit(task),
      first: taskCanMoveFirst(task, tasks),
      cancel: taskCanCancel(task),
      retry: taskCanRetry(task),
    }),
    [task, tasks],
  );
  const { onPress } = handlers;
  const handlePress = useCallback(() => onPress(task), [onPress, task]);
  const hasMenu =
    actions.details || actions.edit || actions.first || actions.cancel || actions.retry;
  return (
    <View style={styles.row} testID={`bot-task-row-${task.number}`}>
      <PressHighlight
        style={styles.press}
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={`${copy.rowMeta(task.number, author)}. ${task.title}. ${statusLabel(copy, state)}${note ? `. ${note}` : ""}`}
        testID={`bot-task-press-${task.number}`}
      >
        <View style={styles.text}>
          <Text style={styles.title} numberOfLines={1}>
            {task.title}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {copy.rowMeta(task.number, author)}
          </Text>
          {note ? (
            <Text
              style={state === "failed" ? styles.noteFailed : styles.note}
              numberOfLines={2}
              testID={`bot-task-note-${task.number}`}
            >
              {note}
            </Text>
          ) : null}
        </View>
        <Text
          style={statusStyle(state)}
          numberOfLines={1}
          testID={`bot-task-status-${task.number}`}
        >
          {statusLabel(copy, state)}
        </Text>
      </PressHighlight>
      {hasMenu ? (
        <TaskMenu task={task} copy={copy} actions={actions} handlers={handlers} />
      ) : (
        // No menu: keep its place, so every state label ends on the same right edge.
        <View style={styles.menuSpacer} />
      )}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center" },
  press: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
  },
  text: { flex: 1, minWidth: 0 },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  noteFailed: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  statusWaiting: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  statusFailed: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  statusActive: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  statusMuted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  menuTrigger: {
    alignItems: "center",
    justifyContent: "center",
    width: MENU_TRIGGER_SIZE,
    height: MENU_TRIGGER_SIZE,
    marginRight: theme.spacing[2],
    borderRadius: theme.borderRadius.base,
  },
  menuSpacer: { width: MENU_TRIGGER_SIZE, marginRight: theme.spacing[2] },
}));
