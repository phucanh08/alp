import type { BotTask } from "@alp/protocol/bot-tasks";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { DEFAULT_BOT_ID } from "@/bot/bot-agent";
import { useBotCopy } from "@/bot/use-bot-copy";
import {
  delegatedPillSegments,
  delegatedStatus,
  delegatedStatusLabel,
  mismatchedBotHost,
  msUntilNextDelegatedExpiry,
  selectDelegatedTasks,
  summarizeDelegated,
} from "@/bot/bot-delegated";
import { resolveBotPresentation, type BotPresentation } from "@/bot/bot-presentation";
import { getBotHostNow } from "@/bot/use-bot-host-sync";
import { useBotsAwaitingPermission } from "@/bot/use-bot-permission-wait";
import { useBotTaskSync } from "@/bot/use-bot-tasks";
import { ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";
import { BotRowGlyph } from "@/components/sidebar/bot-row-glyph";
import { builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { useToast } from "@/contexts/toast-context";
import { useHosts } from "@/runtime/host-runtime";
import { useBotListStore } from "@/stores/bot-list-store";
import { useBotProfileStore } from "@/stores/bot-profile-store";
import { useBotReplyIntentStore } from "@/stores/bot-reply-intent-store";
import { useBotTaskStore } from "@/stores/bot-task-store";
import { buildBotRoute } from "@/utils/host-routes";

const EMPTY_TASKS: readonly BotTask[] = [];

/**
 * What this Main session handed to Bots, as one pill beside its other tracks. A task that waits
 * for the user turns the pill orange and names its Bot; a tap on a task opens that Bot's chat, and
 * a waiting one is picked there for an answer. The Main's own chat has no reply box.
 */
export function DelegatedTasksTrack({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const copy = useBotCopy().tasks;
  const supported = useBotTaskSync(serverId);
  const tasks = useBotTaskStore((state) => state.byHost[serverId]?.tasks) ?? EMPTY_TASKS;
  const names = useBotNames(serverId);
  const now = useExpiryClock(tasks, agentId);
  // A Bot at a permission box stops its running task: the Main's list shows it as waiting.
  const awaiting = useBotsAwaitingPermission(serverId);
  const rows = useMemo(
    () => (supported ? selectDelegatedTasks(tasks, agentId, now, awaiting) : []),
    [agentId, awaiting, now, supported, tasks],
  );
  const summary = useMemo(() => summarizeDelegated(rows, awaiting), [awaiting, rows]);
  const checkOtherHost = useOtherBotHostCheck(serverId);
  const segments = useMemo(
    () =>
      delegatedPillSegments(summary, (botId) => names(botId).label, copy.delegated).map(
        (segment) => ({ bucket: segment.bucket, text: segment.text }),
      ),
    [copy.delegated, names, summary],
  );

  if (rows.length === 0) return null;

  return (
    <ComposerTrackPill
      testID="delegated-tasks"
      panelTitle={copy.delegated.panelTitle}
      segments={segments}
    >
      {rows.map((task) => (
        <DelegatedTaskRow
          key={task.id}
          serverId={serverId}
          task={task}
          presentation={names(task.botId)}
          awaiting={awaiting}
          checkOtherHost={checkOtherHost}
        />
      ))}
    </ComposerTrackPill>
  );
}

function DelegatedTaskRow({
  serverId,
  task,
  presentation,
  awaiting,
  checkOtherHost,
}: {
  serverId: string;
  task: BotTask;
  presentation: BotPresentation;
  awaiting: ReadonlySet<string>;
  /** The host the Bot screen would open, when it is not this Main's host. */
  checkOtherHost: () => OtherBotHost | null;
}): ReactElement {
  const copy = useBotCopy().tasks;
  const toast = useToast();
  const open = useCallback(() => {
    // The Bot screen opens the Bot of its own host: from another host's Main, a tap must not land
    // there, where an answer would go to a different Bot.
    const otherHost = checkOtherHost();
    if (otherHost !== null) {
      toast.show(copy.delegated.otherHost(otherHost.taskHost, otherHost.shownHost));
      return;
    }
    if (task.status === "waiting_user") {
      useBotReplyIntentStore.getState().request({ serverId, botId: task.botId, taskId: task.id });
    }
    router.push(buildBotRoute(task.botId));
  }, [checkOtherHost, copy.delegated, serverId, task.botId, task.id, task.status, toast]);
  // A task at a permission box has no text answer: the tap opens the chat, which holds the box.
  const waiting = delegatedStatus(task, awaiting) === "waiting_user";
  const meta = copy.delegated.rowMeta(
    presentation.label,
    task.number,
    delegatedStatusLabel(task, copy.status, awaiting),
  );
  return (
    <ComposerTrackRow onPress={open} testID={`delegated-task-${task.id}`}>
      {presentation.visual.kind === "default" ? null : (
        <BotRowGlyph visual={presentation.visual} projectViewKey={presentation.label} />
      )}
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {task.title}
        </Text>
        <Text style={waiting ? styles.metaWaiting : styles.meta} numberOfLines={1}>
          {meta}
        </Text>
      </View>
    </ComposerTrackRow>
  );
}

/** Labels for a task whose Bot is on this Main's host while the app shows another host's Bots. */
interface OtherBotHost {
  taskHost: string;
  shownHost: string;
}

/**
 * Asked when a row is tapped, not on every render: null when the Bot screen opens the Bots of this
 * Main's host. Every chat has this list, so nothing here may scan the stores while it only sits.
 */
function useOtherBotHostCheck(serverId: string): () => OtherBotHost | null {
  const hosts = useHosts();
  return useCallback(() => {
    const other = mismatchedBotHost(getBotHostNow().serverId, serverId);
    if (other === null) return null;
    const labelOf = (id: string) => hosts.find((host) => host.serverId === id)?.label ?? id;
    return { taskHost: labelOf(serverId), shownHost: labelOf(other) };
  }, [hosts, serverId]);
}

/** Name and icon of a Bot: the first Bot from this app's profile, the others from the host's list. */
function useBotNames(serverId: string): (botId: string) => BotPresentation {
  const { t } = useTranslation();
  const defaultLabel = t(builtinSidebarNavLabelKey("bot"));
  const name = useBotProfileStore((state) => state.name);
  const icon = useBotProfileStore((state) => state.icon);
  const bots = useBotListStore((state) => state.byHost[serverId]?.bots);
  return useMemo(() => {
    const byId = new Map((bots ?? []).map((bot) => [bot.id, bot]));
    return (botId: string) => {
      const bot = byId.get(botId);
      if (botId === DEFAULT_BOT_ID || !bot) {
        return resolveBotPresentation({
          name: botId === DEFAULT_BOT_ID ? name : null,
          icon: botId === DEFAULT_BOT_ID ? icon : null,
          defaultLabel,
        });
      }
      return resolveBotPresentation({ name: bot.name, icon: bot.icon, defaultLabel });
    };
  }, [bots, defaultLabel, icon, name]);
}

/**
 * The time the list judges "finished a while ago" by. It moves when the tasks change, and once
 * more at the moment the nearest done, cancelled or failed task is due to leave, so it leaves on
 * its own.
 */
function useExpiryClock(tasks: readonly BotTask[], agentId: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
  }, [tasks]);
  useEffect(() => {
    const wait = msUntilNextDelegatedExpiry(tasks, agentId, now);
    if (wait === null) return undefined;
    // +1 so the task is past its limit when the list is judged again.
    const timer = setTimeout(() => setNow(Date.now()), wait + 1);
    return () => clearTimeout(timer);
  }, [agentId, now, tasks]);
  return now;
}

const styles = StyleSheet.create((theme) => ({
  text: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 0 },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  meta: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  metaWaiting: { fontSize: theme.fontSize.sm, color: theme.colors.statusWarning },
}));
