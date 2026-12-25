import MoreHorizontal from "lucide-react-native/icons/ellipsis";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import Trash2 from "lucide-react-native/icons/trash";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ScheduleRun } from "@alp/protocol/schedule/types";
import { BackHeader } from "@/components/headers/back-header";
import { useProviderIcon } from "@/components/provider-icons";
import { scheduleStateBadge } from "@/components/schedules/schedule-row";
import type { ScheduleRowView } from "@/components/schedules/schedules-table";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { SettingsRowHeader } from "@/components/settings/row-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { useIsCompactFormFactor } from "@/constants/layout";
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
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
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
        title: t(
          productName === "Heartbeat" ? "schedules.deleteHeartbeat" : "schedules.deleteSchedule",
        ),
        message: t("schedules.deleteWithHistoryMessage", { title }),
        confirmLabel: t("schedules.delete"),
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
  }, [id, mutations, onBack, productName, runAction, t, title]);

  const repeats = describeCadenceFrequency(schedule.cadence) ?? formatCadence(schedule.cadence);
  const timezone = schedule.cadence.type === "cron" ? schedule.cadence.timezone : undefined;
  const nextRun =
    state === "active" && schedule.nextRunAt ? formatScheduleMoment(schedule.nextRunAt) : null;

  return (
    <View style={styles.container}>
      <BackHeader title={title} onBack={onBack} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          isCompact ? styles.scrollContentCompact : styles.scrollContentWide,
        ]}
        testID="schedule-detail"
      >
        <View style={styles.column}>
          <View style={[styles.titleRow, isCompact ? styles.titleRowCompact : styles.titleRowWide]}>
            <View style={[styles.titleText, isCompact ? null : styles.titleTextWide]}>
              <View style={styles.titleLine}>
                <Text style={styles.title} numberOfLines={2}>
                  {title}
                </Text>
                <StatusBadge label={badge.label} variant={badge.variant} />
              </View>
              <Text style={styles.subtitle}>
                {nextRun ? t("schedules.nextRunAt", { time: nextRun }) : repeats}
              </Text>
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

          <SettingsSection title={t("schedules.details")}>
            <SettingsCard>
              <DetailRow
                label={t("schedules.repeats")}
                value={timezone ? `${repeats} · ${timezone}` : repeats}
              />
              <DetailRow
                label={t(isNewAgent ? "schedules.project" : "schedules.agent")}
                value={row.targetLabel}
              />
              {schedule.target.type === "new-agent" ? (
                <DetailRow
                  label={t("schedules.model")}
                  value={schedule.target.config.model ?? t("schedules.defaultModel")}
                  provider={row.provider}
                  serverId={serverId}
                />
              ) : null}
              {row.singleHost ? null : (
                <DetailRow label={t("schedules.host")} value={row.serverName} />
              )}
              {schedule.maxRuns ? (
                <DetailRow label={t("schedules.maxRuns")} value={String(schedule.maxRuns)} />
              ) : null}
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("schedules.instructions")}>
            <View style={[settingsStyles.card, styles.instructionsCard]}>
              <Text style={styles.instructions} selectable>
                {schedule.prompt}
              </Text>
            </View>
          </SettingsSection>

          <SettingsSection title={t("schedules.history")}>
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
  const { t } = useTranslation();
  return (
    <View style={styles.actions}>
      {isNewAgent ? (
        <View style={styles.activeToggle}>
          <Text style={styles.activeLabel}>{t("schedules.active")}</Text>
          <Switch
            value={active}
            onValueChange={onToggleActive}
            disabled={!canRun || pending !== null}
            accessibilityLabel={t("schedules.enable")}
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
          {t("schedules.runNow")}
        </Button>
      ) : null}
      <DropdownMenu>
        <ToolbarButton kind="menu" label={t("schedules.moreOptions")} testID="schedule-detail-more">
          <ThemedMore size={16} uniProps={mutedColorMapping} />
        </ToolbarButton>
        <DropdownMenuContent align="end" width={200}>
          <DropdownMenuItem leading={editLeading} onSelect={onEdit} testID="schedule-detail-edit">
            {t("schedules.editShort")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            leading={deleteLeading}
            destructive
            status={pending === "delete" ? "pending" : "idle"}
            pendingLabel={t("schedules.deleting")}
            onSelect={onDelete}
            testID="schedule-detail-delete"
          >
            {t("schedules.delete")}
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
}: {
  label: string;
  value: string;
  /** Leads the value with this provider's glyph, for the Model row. */
  provider?: string | null;
  serverId?: string;
}): ReactElement {
  return (
    <SettingsRow label={label}>
      <View style={styles.valueSlot}>
        {provider && serverId ? <ProviderGlyph provider={provider} serverId={serverId} /> : null}
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      </View>
    </SettingsRow>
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
  const { t } = useTranslation();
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
        <Text style={styles.muted}>{t("schedules.noRuns")}</Text>
      </View>
    );
  }
  return (
    <SettingsCard testID="schedule-history">
      {runs.map((run) => (
        <RunRow key={run.id} serverId={serverId} run={run} />
      ))}
    </SettingsCard>
  );
}

function RunRow({ serverId, run }: { serverId: string; run: ScheduleRun }): ReactElement {
  const { t } = useTranslation();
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
  const statusBadge = useMemo(
    () => <StatusBadge label={badge.label} variant={badge.variant} />,
    [badge.label, badge.variant],
  );

  return (
    <SettingsRowHeader
      label={meta}
      hint={failure ?? undefined}
      trailing={statusBadge}
      onPress={handlePress}
      disabled={!agentId}
      accessibilityLabel={t(agentId ? "schedules.openRun" : "schedules.runSummary", {
        time: meta,
        status: badge.label,
      })}
      testID={`schedule-run-${run.id}`}
    />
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
    paddingTop: theme.spacing[6],
    paddingBottom: theme.spacing[12],
    alignItems: "center",
  },
  scrollContentCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  scrollContentWide: {
    paddingHorizontal: theme.spacing[6],
  },
  column: {
    width: "100%",
    maxWidth: 760,
  },
  titleRow: {
    justifyContent: "space-between",
    gap: theme.spacing[4],
    marginBottom: theme.spacing[6],
  },
  titleRowCompact: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  titleRowWide: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  titleText: {
    minWidth: 0,
    gap: theme.spacing[2],
  },
  titleTextWide: {
    flex: 1,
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
  valueSlot: {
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
  // Static color holder for spinners and dynamic icons (no useUnistyles).
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
