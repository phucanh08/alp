import { useTranslation } from "react-i18next";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { ScrollView, Text, View } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down";
import ListFilter from "lucide-react-native/icons/list-filter";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import Timer from "lucide-react-native/icons/timer";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { MenuHeader } from "@/components/headers/menu-header";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker";
import { ScheduleDetail } from "@/components/schedules/schedule-detail";
import { ScheduleFormSheet } from "@/components/schedules/schedule-form-sheet";
import { ScheduleTemplatesGrid } from "@/components/schedules/schedule-templates-grid";
import { SchedulesTable, type ScheduleRowView } from "@/components/schedules/schedules-table";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import {
  useSchedules,
  type AggregateLoadState,
  type AggregatedSchedule,
  type ScheduleHostWarning,
} from "@/hooks/use-schedules";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { resolveSchedule, type ScheduleTargetAgent } from "@/schedules/schedule-derivation";
import type { ScheduleFormDraft } from "@/schedules/schedule-form-model";
import {
  buildProjectNameByCwd,
  buildScheduleProjectTargets,
} from "@/schedules/schedule-project-targets";
import { scheduleTemplateDraft, type ScheduleTemplate } from "@/schedules/schedule-templates";
import {
  SCHEDULE_SORT_OPTIONS,
  SCHEDULE_STATUS_FILTER_OPTIONS,
  filterAndSortScheduleRows,
  type ScheduleSort,
  type ScheduleStatusFilter,
} from "@/schedules/schedule-list-view";
import type { Theme } from "@/styles/theme";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import type { ScheduleSummary } from "@alp/protocol/schedule/types";
import { resolveSchedulesScreenBodyState } from "./schedules-screen-state";

type FormState =
  | { mode: "closed" }
  | { mode: "create"; draft?: ScheduleFormDraft }
  | { mode: "edit"; serverId: string; schedule: ScheduleSummary };

type SchedulesTab = "yours" | "templates";

const EMPTY_SCHEDULES: AggregatedSchedule[] = [];

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedSearch = withUnistyles(Search);
const ThemedFilter = withUnistyles(ListFilter);
const ThemedSort = withUnistyles(ArrowUpDown);
const ThemedTimer = withUnistyles(Timer);

export function SchedulesScreen(): ReactElement {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return <SchedulesScreenContent />;
}

function SchedulesScreenContent(): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const { loadState, hostWarnings, isError, refetch } = useSchedules();
  const schedules = loadState.status === "loaded" ? loadState.data : EMPTY_SCHEDULES;
  const { agents } = useAggregatedAgents({ includeArchived: true });
  const { projects } = useProjects();
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const runtimeVersion = useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    () => runtime.getVersion(),
    () => runtime.getVersion(),
  );

  // Per-host agent-directory readiness from the runtime, not the aggregate agent
  // flag: the aggregate `isInitialLoad` flips false as soon as *any* host has
  // agents, so a still-loading host would falsely mark its agent-target
  // schedules "gone". `hasEverLoadedAgentDirectory` is true only once that
  // host's directory has loaded at least once.
  const agentDirReadyHosts = useMemo(() => {
    void runtimeVersion;
    const ready = new Set<string>();
    for (const host of hosts) {
      if (runtime.getSnapshot(host.serverId)?.hasEverLoadedAgentDirectory) {
        ready.add(host.serverId);
      }
    }
    return ready;
  }, [hosts, runtime, runtimeVersion]);

  const [form, setForm] = useState<FormState>({ mode: "closed" });
  const [tab, setTab] = useState<SchedulesTab>("yours");
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("all");
  const [sort, setSort] = useState<ScheduleSort>("next-run");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [openScheduleKey, setOpenScheduleKey] = useState<string | null>(null);
  const tabOptions = useMemo<{ value: SchedulesTab; label: string; testID: string }[]>(
    () => [
      { value: "yours", label: t("schedules.tabs.yours"), testID: "schedules-tab-yours" },
      {
        value: "templates",
        label: t("schedules.tabs.templates"),
        testID: "schedules-tab-templates",
      },
    ],
    [t],
  );

  useEffect(() => {
    if (
      selectedHost !== ALL_HOSTS_OPTION_ID &&
      !hosts.some((host) => host.serverId === selectedHost)
    ) {
      setSelectedHost(ALL_HOSTS_OPTION_ID);
    }
  }, [hosts, selectedHost]);

  const openCreate = useCallback(() => setForm({ mode: "create" }), []);
  const openTemplate = useCallback((template: ScheduleTemplate) => {
    setForm({ mode: "create", draft: scheduleTemplateDraft(template, getDeviceTimeZone()) });
  }, []);
  const openEdit = useCallback((schedule: AggregatedSchedule) => {
    setForm({ mode: "edit", serverId: schedule.serverId, schedule });
  }, []);
  const openDetail = useCallback((schedule: AggregatedSchedule) => {
    setOpenScheduleKey(`${schedule.serverId}:${schedule.id}`);
  }, []);
  const closeDetail = useCallback(() => setOpenScheduleKey(null), []);
  const closeForm = useCallback(() => setForm({ mode: "closed" }), []);
  const toggleSearch = useCallback(() => {
    setSearchOpen((open) => {
      if (open) {
        setSearchQuery("");
      }
      return !open;
    });
  }, []);

  const agentsByKey = useMemo(() => {
    const map = new Map<string, ScheduleTargetAgent>();
    for (const agent of agents) {
      map.set(`${agent.serverId}:${agent.id}`, { title: agent.title, provider: agent.provider });
    }
    return map;
  }, [agents]);

  const projectNameByCwd = useMemo(
    () => buildProjectNameByCwd(buildScheduleProjectTargets(projects)),
    [projects],
  );

  const allRows = useMemo<ScheduleRowView[]>(() => {
    const now = Date.now();
    const singleHost = hosts.length <= 1;
    return schedules.map((schedule) => {
      const resolved = resolveSchedule({
        schedule,
        serverId: schedule.serverId,
        now,
        agentsByKey,
        projectNameByCwd,
        t,
        agentDataLoaded: agentDirReadyHosts.has(schedule.serverId),
      });
      return {
        schedule,
        targetLabel: resolved.target.label,
        provider: resolved.target.provider,
        state: resolved.state,
        serverName: schedule.serverName,
        singleHost,
      };
    });
  }, [schedules, agentsByKey, projectNameByCwd, agentDirReadyHosts, hosts.length, t]);

  const visibleRows = useMemo(
    () =>
      filterAndSortScheduleRows(allRows, {
        serverId: selectedHost === ALL_HOSTS_OPTION_ID ? null : selectedHost,
        status: statusFilter,
        query: searchQuery,
        sort,
      }),
    [allRows, selectedHost, statusFilter, searchQuery, sort],
  );

  const openRow = useMemo(
    () =>
      openScheduleKey
        ? (allRows.find(
            (row) => `${row.schedule.serverId}:${row.schedule.id}` === openScheduleKey,
          ) ?? null)
        : null,
    [allRows, openScheduleKey],
  );

  // A schedule deleted elsewhere (or from its own page) drops the page.
  useEffect(() => {
    if (openScheduleKey && loadState.status === "loaded" && !openRow) {
      setOpenScheduleKey(null);
    }
  }, [loadState.status, openRow, openScheduleKey]);

  const handleEditOpenRow = useCallback(() => {
    if (openRow) {
      openEdit(openRow.schedule);
    }
  }, [openEdit, openRow]);

  const showLoadError = isError && loadState.status !== "loaded";
  const formSheet = (
    <ScheduleFormSheet
      serverId={form.mode === "edit" ? form.serverId : undefined}
      visible={form.mode === "create" || form.mode === "edit"}
      onClose={closeForm}
      mode={form.mode === "edit" ? "edit" : "create"}
      schedule={form.mode === "edit" ? form.schedule : undefined}
      draft={form.mode === "create" ? form.draft : undefined}
    />
  );

  if (openRow) {
    return (
      <View style={styles.container}>
        <ScheduleDetail row={openRow} onBack={closeDetail} onEdit={handleEditOpenRow} />
        {formSheet}
      </View>
    );
  }

  const gutterStyle = isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide;
  const filtersActive = statusFilter !== "all" || selectedHost !== ALL_HOSTS_OPTION_ID;

  return (
    <View style={styles.container}>
      <MenuHeader title={t("schedules.title")} />
      <View style={[styles.toolbar, gutterStyle]}>
        <SegmentedControl
          value={tab}
          onValueChange={setTab}
          options={tabOptions}
          testID="schedules-tabs"
        />
        <View style={styles.toolbarActions}>
          {tab === "yours" ? (
            <>
              <ToolbarButton
                label={t("schedules.search")}
                selected={searchOpen}
                onPress={toggleSearch}
                testID="schedules-search-toggle"
              >
                <ThemedSearch size={16} uniProps={mutedColorMapping} />
              </ToolbarButton>
              <SchedulesFilterMenu
                hosts={hosts}
                status={statusFilter}
                onStatusChange={setStatusFilter}
                selectedHost={selectedHost}
                onHostChange={setSelectedHost}
                active={filtersActive}
              />
              <SchedulesSortMenu sort={sort} onSortChange={setSort} />
            </>
          ) : null}
          <Button variant="default" leftIcon={Plus} onPress={openCreate} testID="schedules-new">
            {t("schedules.new")}
          </Button>
        </View>
      </View>
      {tab === "yours" && searchOpen ? (
        <View style={[styles.searchRow, gutterStyle]}>
          <SearchField
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={t("schedules.search")}
            clearAccessibilityLabel={t("schedules.clearSearch")}
            clearOnEscape
            fullWidth
            testID="schedules-search"
          />
        </View>
      ) : null}
      {tab === "templates" ? (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          <View style={gutterStyle}>
            <ScheduleTemplatesGrid onPick={openTemplate} />
          </View>
        </ScrollView>
      ) : (
        <SchedulesScreenBody
          rows={visibleRows}
          loadState={loadState}
          hostWarnings={hostWarnings}
          showLoadError={showLoadError}
          hasQuery={searchQuery.trim().length > 0 || filtersActive}
          onRetry={refetch}
          onCreate={openCreate}
          onPickTemplate={openTemplate}
          onEdit={openEdit}
          onOpen={openDetail}
        />
      )}
      {formSheet}
    </View>
  );
}

/** One radio-style row in a filter or sort menu; binds its value so the menu passes a stable handler. */
function ChoiceMenuItem<TValue extends string>({
  value,
  selected,
  onChoose,
  label,
  testID,
}: {
  value: TValue;
  selected: boolean;
  onChoose: (value: TValue) => void;
  label: string;
  testID: string;
}): ReactElement {
  const handleSelect = useCallback(() => onChoose(value), [onChoose, value]);
  return (
    <DropdownMenuItem selected={selected} showSelectedCheck onSelect={handleSelect} testID={testID}>
      {label}
    </DropdownMenuItem>
  );
}

function SchedulesFilterMenu({
  hosts,
  status,
  onStatusChange,
  selectedHost,
  onHostChange,
  active,
}: {
  hosts: ReturnType<typeof useHosts>;
  status: ScheduleStatusFilter;
  onStatusChange: (value: ScheduleStatusFilter) => void;
  selectedHost: string;
  onHostChange: (serverId: string) => void;
  active: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <ToolbarButton
        kind="menu"
        label={t("schedules.filter")}
        selected={active}
        testID="schedules-filter-trigger"
      >
        <ThemedFilter size={16} uniProps={mutedColorMapping} />
      </ToolbarButton>
      <DropdownMenuContent align="end" width={220}>
        <DropdownMenuLabel>{t("schedules.status")}</DropdownMenuLabel>
        {SCHEDULE_STATUS_FILTER_OPTIONS.map((option) => (
          <ChoiceMenuItem
            key={option.value}
            value={option.value}
            selected={status === option.value}
            onChoose={onStatusChange}
            label={t(option.labelKey)}
            testID={`schedules-filter-${option.value}`}
          />
        ))}
        {hosts.length > 1 ? <DropdownMenuSeparator /> : null}
        {hosts.length > 1 ? <DropdownMenuLabel>{t("schedules.host")}</DropdownMenuLabel> : null}
        {hosts.length > 1 ? (
          <ChoiceMenuItem
            value={ALL_HOSTS_OPTION_ID}
            selected={selectedHost === ALL_HOSTS_OPTION_ID}
            onChoose={onHostChange}
            label={t("schedules.allHosts")}
            testID="schedules-filter-host-all"
          />
        ) : null}
        {hosts.length > 1
          ? hosts.map((host) => (
              <ChoiceMenuItem
                key={host.serverId}
                value={host.serverId}
                selected={selectedHost === host.serverId}
                onChoose={onHostChange}
                label={host.label}
                testID={`schedules-filter-host-${host.serverId}`}
              />
            ))
          : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SchedulesSortMenu({
  sort,
  onSortChange,
}: {
  sort: ScheduleSort;
  onSortChange: (value: ScheduleSort) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <ToolbarButton kind="menu" label={t("schedules.sort")} testID="schedules-sort-trigger">
        <ThemedSort size={16} uniProps={mutedColorMapping} />
      </ToolbarButton>
      <DropdownMenuContent align="end" width={200}>
        <DropdownMenuLabel>{t("schedules.sortBy")}</DropdownMenuLabel>
        {SCHEDULE_SORT_OPTIONS.map((option) => (
          <ChoiceMenuItem
            key={option.value}
            value={option.value}
            selected={sort === option.value}
            onChoose={onSortChange}
            label={t(option.labelKey)}
            testID={`schedules-sort-${option.value}`}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SchedulesScreenBody({
  rows,
  loadState,
  hostWarnings,
  showLoadError,
  hasQuery,
  onRetry,
  onCreate,
  onPickTemplate,
  onEdit,
  onOpen,
}: {
  rows: ScheduleRowView[];
  loadState: AggregateLoadState<AggregatedSchedule>;
  hostWarnings: ScheduleHostWarning[];
  showLoadError: boolean;
  hasQuery: boolean;
  onRetry: () => void;
  onCreate: () => void;
  onPickTemplate: (template: ScheduleTemplate) => void;
  onEdit: (schedule: AggregatedSchedule) => void;
  onOpen: (schedule: AggregatedSchedule) => void;
}): ReactElement {
  const { t } = useTranslation();
  const bodyState = resolveSchedulesScreenBodyState({ loadState, showLoadError });

  if (bodyState.kind === "loading") {
    return (
      <View style={styles.centered}>
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  }

  if (bodyState.kind === "load-error") {
    return (
      <View style={styles.centered}>
        <Text style={styles.message}>{t("schedules.loadFailed")}</Text>
        <Button variant="ghost" onPress={onRetry} testID="schedules-retry">
          {t("schedules.retry")}
        </Button>
      </View>
    );
  }

  let content: ReactElement;
  if (bodyState.kind === "empty") {
    content = <SchedulesEmptyState onCreate={onCreate} onPickTemplate={onPickTemplate} />;
  } else if (rows.length === 0) {
    content = (
      <View style={styles.noMatches} testID="schedules-no-matches">
        <Text style={styles.message}>
          {hasQuery ? t("schedules.noMatches") : t("schedules.noSchedules")}
        </Text>
      </View>
    );
  } else {
    content = <SchedulesTable rows={rows} onEditSchedule={onEdit} onOpenSchedule={onOpen} />;
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      testID="schedules-list"
    >
      {hostWarnings.length > 0 ? <ScheduleHostWarningsBanner warnings={hostWarnings} /> : null}
      {content}
    </ScrollView>
  );
}

/**
 * No schedules on any host: a short invitation, then the templates right
 * below it so the first schedule is one tap away.
 */
function SchedulesEmptyState({
  onCreate,
  onPickTemplate,
}: {
  onCreate: () => void;
  onPickTemplate: (template: ScheduleTemplate) => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View
      style={isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide}
      testID="schedules-empty"
    >
      <View style={styles.emptyHero}>
        <ThemedTimer size={48} strokeWidth={1.25} uniProps={mutedColorMapping} />
        <Text style={styles.emptyTitle}>{t("schedules.noSchedules")}</Text>
        <Text style={styles.emptyDescription}>{t("schedules.emptyDescription")}</Text>
        <Button variant="secondary" onPress={onCreate} testID="schedules-empty-new">
          {t("schedules.setUpManually")}
        </Button>
      </View>
      <View style={styles.divider} />
      <ScheduleTemplatesGrid onPick={onPickTemplate} />
    </View>
  );
}

function ScheduleHostWarningsBanner({
  warnings,
}: {
  warnings: ScheduleHostWarning[];
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View style={isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide}>
      <View style={styles.errorsBanner} testID="schedules-host-errors">
        {warnings.map((warning) => (
          <Text key={warning.serverId} style={styles.errorsBannerText}>
            {`${warning.serverName}: ${t(warning.reason === "connecting" ? "schedules.connecting" : "schedules.hostLoadFailed")}`}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[6],
    padding: theme.spacing[6],
  },
  horizontalGutterCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  horizontalGutterWide: {
    paddingHorizontal: theme.spacing[6],
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
  },
  toolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  searchRow: {
    paddingTop: theme.spacing[3],
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  errorsBanner: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1],
  },
  errorsBannerText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  emptyHero: {
    alignItems: "center",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[8],
    paddingBottom: theme.spacing[8],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    maxWidth: 420,
  },
  divider: {
    height: 1,
    backgroundColor: theme.colors.border,
    marginBottom: theme.spacing[6],
  },
  noMatches: {
    paddingVertical: theme.spacing[8],
    alignItems: "center",
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  // Static color holder read by the spinner; keeps the muted token without
  // useUnistyles (banned in new code).
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));
