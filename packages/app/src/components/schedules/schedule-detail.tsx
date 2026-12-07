import ChevronRight from "lucide-react-native/icons/chevron-right";
import MoreHorizontal from "lucide-react-native/icons/ellipsis";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import Trash2 from "lucide-react-native/icons/trash";
import { useCallback, useState, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ScheduleRun } from "@alp/protocol/schedule/types";
import { BackHeader } from "@/components/headers/back-header";
import { useProviderIcon } from "@/components/provider-icons";
import { scheduleStateBadge } from "@/components/schedules/schedule-row";
import type { ScheduleRowView } from "@/components/schedules/schedules-table";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { useScheduleRuns } from "@/hooks/use-schedule-runs";
import { describeCadenceFrequency } from "@/schedules/schedule-frequency";
import {
  formatRunDuration,
  formatScheduleMoment,
  runStatusBadge,
} from "@/schedules/schedule-run-format";
import { settingsStyles } from "@/styles/settings";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { formatCadence, resolveScheduleTitle, scheduleProductName } from "@/utils/schedule-format";

const ThemedMore = withUnistyles(MoreHorizontal);
const ThemedPencil = withUnistyles(Pencil);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedChevronRight = withUnistyles(ChevronRight);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const destructiveColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });

const MENU_ICON_SIZE = 14;

const editLeading = <ThemedPencil size={MENU_ICON_SIZE} uniProps={mutedColorMapping} />;
const deleteLeading = <ThemedTrash2 size={MENU_ICON_SIZE} uniProps={destructiveColorMapping} />;

interface ScheduleDetailProps {
  row: ScheduleRowView;
  onBack: () => void;
  onEdit: () => void;
}

type PendingAction = "toggle" | "runNow" | "delete";

/**
 * One schedule's page: what it does, when it repeats, and every run so far.
 * Run now, the Active switch and the overflow menu act on the schedule's host.
 */
export function ScheduleDetail({ row, onBack, onEdit }: ScheduleDetailProps): ReactElement {
  const { schedule, state } = row;
  const { id, serverId } = schedule;
  const title = resolveScheduleTitle(schedule);
  const productName = scheduleProductName(schedule);
  const mutations = useScheduleMutations({ serverId });
  const runsQuery = useScheduleRuns({ serverId, scheduleId: id });
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isNewAgent = schedule.target.type === "new-agent";
  const canRun = isNewAgent && (state === "active" || state === "paused");
  const badge = scheduleStateBadge(state);

  const runAction = useCallback(
    async (action: PendingAction, work: () => Promise<void>): Promise<boolean> => {
      setPending(action);
      setActionError(null);
      try {
        await work();
        return true;
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setPending(null);
      }
    },
    [],
  );

  const handleToggleActive = useCallback(
    (next: boolean) => {
      void runAction("toggle", () =>
        next ? mutations.resumeSchedule(id) : mutations.pauseSchedule(id),
      );
    },
    [id, mutations, runAction],
  );

  const handleRunNow = useCallback(() => {
    void (async () => {
      const ok = await runAction("runNow", () => mutations.runScheduleNow(id));
      if (ok) {
        runsQuery.refetch();
      }
    })();
  }, [id, mutations, runAction, runsQuery]);

  const handleDelete = useCallback(() => {
    void (async () => {
      const confirmed = await confirmDialog({
        title: `Delete ${productName.toLowerCase()}`,
        message: `Delete "${title}"? Its run history goes with it. This cannot be undone.`,
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      const ok = await runAction("delete", () => mutations.deleteSchedule(id));
      if (ok) {
        onBack();
      }
    })();
  }, [id, mutations, onBack, productName, runAction, title]);

  const repeats = describeCadenceFrequency(schedule.cadence) ?? formatCadence(schedule.cadence);
  const timezone = schedule.cadence.type === "cron" ? schedule.cadence.timezone : undefined;
  const nextRun =
    state === "active" && schedule.nextRunAt ? formatScheduleMoment(schedule.nextRunAt) : null;

  return (
    <View style={styles.container}>
      <BackHeader title={title} onBack={onBack} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        testID="schedule-detail"
      >
        <View style={styles.column}>
          <View style={styles.titleRow}>
            <View style={styles.titleText}>
              <View style={styles.titleLine}>
                <Text style={styles.title} numberOfLines={2}>
                  {title}
                </Text>
                <StatusBadge label={badge.label} variant={badge.variant} />
              </View>
              <Text style={styles.subtitle}>{nextRun ? `Next run: ${nextRun}` : repeats}</Text>
            </View>
            <DetailActions
              isNewAgent={isNewAgent}
              active={schedule.status === "active"}
              canRun={canRun}
              pending={pending}
              onToggleActive={handleToggleActive}
              onRunNow={handleRunNow}
              onEdit={onEdit}
              onDelete={handleDelete}
            />
          </View>
          {actionError ? <Text style={settingsStyles.rowError}>{actionError}</Text> : null}

          <SettingsSection title="Details">
            <View style={settingsStyles.card}>
              <DetailRow
                label="Repeats"
                value={timezone ? `${repeats} · ${timezone}` : repeats}
                isFirst
              />
              <DetailRow label={isNewAgent ? "Project" : "Agent"} value={row.targetLabel} />
              {schedule.target.type === "new-agent" ? (
                <DetailRow
                  label="Model"
                  value={schedule.target.config.model ?? "Default model"}
                  provider={row.provider}
                  serverId={serverId}
                />
              ) : null}
              {row.singleHost ? null : <DetailRow label="Host" value={row.serverName} />}
              {schedule.maxRuns ? (
                <DetailRow label="Max runs" value={String(schedule.maxRuns)} />
              ) : null}
            </View>
          </SettingsSection>

          <SettingsSection title="Instructions">
            <View style={[settingsStyles.card, styles.instructionsCard]}>
              <Text style={styles.instructions} selectable>
                {schedule.prompt}
              </Text>
            </View>
          </SettingsSection>

          <SettingsSection title="History">
            <RunHistory
              serverId={serverId}
              runs={runsQuery.runs}
              isLoading={runsQuery.isLoading}
              error={runsQuery.error}
            />
          </SettingsSection>
        </View>
      </ScrollView>
    </View>
  );
}

function DetailActions({
  isNewAgent,
  active,
  canRun,
  pending,
  onToggleActive,
  onRunNow,
  onEdit,
  onDelete,
}: {
  isNewAgent: boolean;
  active: boolean;
  canRun: boolean;
  pending: PendingAction | null;
  onToggleActive: (next: boolean) => void;
  onRunNow: () => void;
  onEdit: () => void;
  onDelete: () => void;
}): ReactElement {
  return (
    <View style={styles.actions}>
      {isNewAgent ? (
        <View style={styles.activeToggle}>
          <Text style={styles.activeLabel}>Active</Text>
          <Switch
            value={active}
            onValueChange={onToggleActive}
            disabled={!canRun || pending !== null}
            accessibilityLabel="Enable schedule"
            testID="schedule-detail-active-switch"
          />
        </View>
      ) : null}
      {isNewAgent ? (
        <Button
          variant="outline"
          leftIcon={Play}
          onPress={onRunNow}
          disabled={!canRun}
          loading={pending === "runNow"}
          testID="schedule-detail-run-now"
        >
          Run now
        </Button>
      ) : null}
      <DropdownMenu>
        <ToolbarButton kind="menu" label="More options" testID="schedule-detail-more">
          <ThemedMore size={16} uniProps={mutedColorMapping} />
        </ToolbarButton>
        <DropdownMenuContent align="end" width={200}>
          <DropdownMenuItem leading={editLeading} onSelect={onEdit} testID="schedule-detail-edit">
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            leading={deleteLeading}
            destructive
            status={pending === "delete" ? "pending" : "idle"}
            pendingLabel="Deleting..."
            onSelect={onDelete}
            testID="schedule-detail-delete"
          >
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

function DetailRow({
  label,
  value,
  provider,
  serverId,
  isFirst = false,
}: {
  label: string;
  value: string;
  /** Leads the value with this provider's glyph, for the Model row. */
  provider?: string | null;
  serverId?: string;
  isFirst?: boolean;
}): ReactElement {
  return (
    <View style={isFirst ? settingsStyles.row : detailRowBorderStyle}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.valueSlot}>
        {provider && serverId ? <ProviderGlyph provider={provider} serverId={serverId} /> : null}
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      </View>
    </View>
  );
}

function RunHistory({
  serverId,
  runs,
  isLoading,
  error,
}: {
  serverId: string;
  runs: ScheduleRun[];
  isLoading: boolean;
  error: Error | null;
}): ReactElement {
  if (isLoading) {
    return (
      <View style={[settingsStyles.card, styles.historyMessage]}>
        <LoadingSpinner size={14} color={styles.spinner.color} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={[settingsStyles.card, styles.historyMessage]}>
        <Text style={settingsStyles.rowError}>{error.message}</Text>
      </View>
    );
  }
  if (runs.length === 0) {
    return (
      <View style={[settingsStyles.card, styles.historyMessage]} testID="schedule-history-empty">
        <Text style={styles.muted}>No runs yet.</Text>
      </View>
    );
  }
  return (
    <View style={settingsStyles.card} testID="schedule-history">
      {runs.map((run, index) => (
        <RunRow key={run.id} serverId={serverId} run={run} isFirst={index === 0} />
      ))}
    </View>
  );
}

function RunRow({
  serverId,
  run,
  isFirst,
}: {
  serverId: string;
  run: ScheduleRun;
  isFirst: boolean;
}): ReactElement {
  const badge = runStatusBadge(run.status);
  const duration = formatRunDuration(run);
  const { agentId } = run;
  const handlePress = useCallback(() => {
    if (agentId) {
      navigateToAgent({ serverId, agentId, workspaceId: run.workspaceId ?? null });
    }
  }, [agentId, run.workspaceId, serverId]);
  const meta = [formatScheduleMoment(run.startedAt), duration].filter(Boolean).join(" · ");
  const failure = run.status === "failed" ? run.error : null;

  return (
    <PressHighlight
      onPress={handlePress}
      disabled={!agentId}
      style={isFirst ? settingsStyles.row : detailRowBorderStyle}
      highlightStyle={styles.rowPressed}
      accessibilityRole="button"
      accessibilityLabel={agentId ? `Open run from ${meta}` : meta}
      testID={`schedule-run-${run.id}`}
    >
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {meta}
        </Text>
        {failure ? (
          <Text style={settingsStyles.rowError} numberOfLines={2}>
            {failure}
          </Text>
        ) : null}
      </View>
      <View style={styles.runTrailing}>
        <StatusBadge label={badge.label} variant={badge.variant} />
        {agentId ? <ThemedChevronRight size={16} uniProps={mutedColorMapping} /> : null}
      </View>
    </PressHighlight>
  );
}

function ProviderGlyph({
  provider,
  serverId,
}: {
  provider: string | null;
  serverId: string;
}): ReactElement | null {
  const Icon = useProviderIcon(provider ?? "", serverId);
  if (!provider) {
    return null;
  }
  return <Icon size={16} color={styles.spinner.color} />;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingTop: theme.spacing[6],
    paddingBottom: theme.spacing[12],
    alignItems: "center",
  },
  column: {
    width: "100%",
    maxWidth: 760,
  },
  titleRow: {
    flexDirection: { xs: "column", md: "row" },
    alignItems: { xs: "stretch", md: "flex-start" },
    justifyContent: "space-between",
    gap: theme.spacing[4],
    marginBottom: theme.spacing[6],
  },
  titleText: {
    flex: { xs: undefined, md: 1 },
    minWidth: 0,
    gap: theme.spacing[2],
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
    flexShrink: 1,
  },
  subtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  activeToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  activeLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    marginRight: theme.spacing[4],
  },
  valueSlot: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  value: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "right",
  },
  instructionsCard: {
    padding: theme.spacing[4],
  },
  instructions: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: theme.fontSize.base * 1.5,
  },
  historyMessage: {
    padding: theme.spacing[4],
    alignItems: "flex-start",
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  runTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  rowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  // Static color holder for spinners and dynamic icons (no useUnistyles).
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));

const detailRowBorderStyle = [settingsStyles.row, settingsStyles.rowBorder];
