import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { BotTask } from "@alp/protocol/bot-tasks";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { ScrollView } from "@/components/ui/scroll-view";
import type { BotTasksCopy } from "@/bot/bot-tasks-copy";
import {
  describeRowNote,
  describeTaskAuthor,
  type BotBlockedCard,
  type BotBlockedView,
  type BotTaskGroup,
  type BotTaskGroupId,
} from "@/bot/bot-task-view";
import type { BotTaskListStatus } from "@/stores/bot-task-store";
import { BotTaskRowView, type BotTaskRowHandlers } from "./bot-task-row";

/** Finished tasks shown before "Show more"; the column is a glance at what is open. */
export const DONE_VISIBLE_ROWS = 5;

function groupTitle(copy: BotTasksCopy, id: BotTaskGroupId): string {
  if (id === "needs_you") return copy.groups.needsYou;
  if (id === "running") return copy.groups.running;
  if (id === "queued") return copy.groups.queued;
  return copy.groups.done;
}

function GroupView({
  group,
  copy,
  tasks,
  agentTitle,
  handlers,
}: {
  group: BotTaskGroup;
  copy: BotTasksCopy;
  tasks: readonly BotTask[];
  agentTitle: (agentId: string) => string | null;
  handlers: BotTaskRowHandlers;
}): ReactElement {
  const [showAll, setShowAll] = useState(false);
  const toggle = useCallback(() => setShowAll((value) => !value), []);
  const limited = group.id === "done" && group.rows.length > DONE_VISIBLE_ROWS;
  const rows = limited && !showAll ? group.rows.slice(0, DONE_VISIBLE_ROWS) : group.rows;
  return (
    <View style={styles.group} testID={`bot-task-group-${group.id}`}>
      <View style={styles.groupHeader}>
        <Text style={styles.groupTitle} accessibilityRole="header">
          {groupTitle(copy, group.id)}
        </Text>
        <Text style={styles.groupCount}>{group.rows.length}</Text>
      </View>
      <View style={styles.list}>
        {rows.map((row) => (
          <BotTaskRowView
            key={row.task.id}
            row={row}
            copy={copy}
            author={describeTaskAuthor(row.task, copy.author, agentTitle)}
            note={describeRowNote(row.task, copy.reasons)}
            tasks={tasks}
            handlers={handlers}
          />
        ))}
        {limited ? (
          <Button variant="ghost" size="sm" onPress={toggle} testID="bot-task-done-toggle">
            {showAll ? copy.showLessDone : copy.showMoreDone(group.rows.length)}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The Việc column: the title and "Thêm việc", the groups of tasks, what to do when the Bot is not
 * open, and below them whatever the screen adds (the sessions and the autonomy area).
 */
export function BotTasksPanel({
  copy,
  retryLabel,
  showTitle,
  status,
  error,
  groups,
  tasks,
  agentTitle,
  blockedView,
  handlers,
  onAdd,
  onRetryLoad,
  onOpenBot,
  children,
}: {
  copy: BotTasksCopy;
  retryLabel: string;
  /** The sheet already has the title in its header. */
  showTitle: boolean;
  status: BotTaskListStatus | "idle";
  error: string | null;
  groups: readonly BotTaskGroup[];
  tasks: readonly BotTask[];
  agentTitle: (agentId: string) => string | null;
  blockedView: BotBlockedView;
  handlers: BotTaskRowHandlers;
  onAdd: () => void;
  onRetryLoad: () => void;
  onOpenBot: () => void;
  children?: ReactNode;
}): ReactElement {
  const loadingFirst = (status === "loading" || status === "idle") && groups.length === 0;
  const failedEmpty = status === "failed" && groups.length === 0;
  const empty = !loadingFirst && !failedEmpty && groups.length === 0;
  const header = useMemo(
    () => (
      <View style={styles.header}>
        {showTitle ? <Text style={styles.title}>{copy.title}</Text> : <View />}
        <Button variant="outline" size="sm" onPress={onAdd} testID="bot-tasks-add">
          {copy.add}
        </Button>
      </View>
    ),
    [copy.add, copy.title, onAdd, showTitle],
  );
  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      testID="bot-tasks-panel"
    >
      {header}
      <BlockedNotice view={blockedView} copy={copy} onOpenBot={onOpenBot} />
      {status === "failed" && groups.length > 0 ? (
        <View style={styles.notice} testID="bot-tasks-load-error">
          <Text style={styles.noticeError}>{error ?? copy.loadFailed}</Text>
          <Button variant="outline" size="sm" onPress={onRetryLoad}>
            {retryLabel}
          </Button>
        </View>
      ) : null}
      {loadingFirst ? (
        <Text style={styles.muted} testID="bot-tasks-loading">
          {copy.loading}
        </Text>
      ) : null}
      {failedEmpty ? (
        <View style={styles.notice} testID="bot-tasks-load-error">
          <Text style={styles.noticeError}>{error ?? copy.loadFailed}</Text>
          <Button variant="outline" size="sm" onPress={onRetryLoad}>
            {retryLabel}
          </Button>
        </View>
      ) : null}
      {empty ? (
        <Text style={styles.muted} testID="bot-tasks-empty">
          {copy.empty}
        </Text>
      ) : null}
      {groups.map((group) => (
        <GroupView
          key={group.id}
          group={group}
          copy={copy}
          tasks={tasks}
          agentTitle={agentTitle}
          handlers={handlers}
        />
      ))}
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  scroll: { flex: 1, minHeight: 0 },
  content: { paddingBottom: theme.spacing[4] },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[1],
    gap: theme.spacing[2],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  group: { paddingHorizontal: theme.spacing[3], paddingTop: theme.spacing[3] },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  groupTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  groupCount: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  list: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[3],
  },
  notice: {
    marginHorizontal: theme.spacing[3],
    marginTop: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  noticeTitle: { color: theme.colors.foreground, fontWeight: theme.fontWeight.medium },
  noticeBody: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  noticeError: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));

/** Why the queue is not moving, when it is not just waiting its turn. */
function BlockedNotice({
  view,
  copy,
  onOpenBot,
}: {
  view: BotBlockedView;
  copy: BotTasksCopy;
  onOpenBot: () => void;
}): ReactElement | null {
  if (!view) return null;
  if (view.kind === "line") {
    return (
      <Text style={styles.muted} testID={`bot-tasks-${view.code}`}>
        {view.code === "opening" ? copy.blocked.opening : copy.blocked.unknown}
      </Text>
    );
  }
  const card = blockedCard(copy, view.code);
  return (
    <View style={styles.notice} testID="bot-tasks-blocked" accessibilityRole="alert">
      <Text style={styles.noticeTitle}>{card.title}</Text>
      <Text style={styles.noticeBody}>{card.body}</Text>
      {card.action ? (
        <Button variant="outline" size="sm" onPress={onOpenBot} testID="bot-tasks-open-bot">
          {card.action}
        </Button>
      ) : null}
    </View>
  );
}

function blockedCard(
  copy: BotTasksCopy,
  code: BotBlockedCard,
): { title: string; body: string; action?: string } {
  switch (code) {
    case "not_set_up":
      return copy.blocked.notSetUp;
    case "no_ready_provider":
      return copy.blocked.noReadyProvider;
    case "provider_not_ready":
      return copy.blocked.providerNotReady;
    case "model_not_found":
      return copy.blocked.modelNotFound;
    case "open_failed":
      return copy.blocked.openFailed;
  }
}
