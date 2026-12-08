import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import type { UtracodeMainMode, UtracodeRunSummary } from "@alp/protocol/messages";
import { useHostFeature } from "@/runtime/host-features";
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { LibraryEntrySheet, type EditorTarget } from "./entry-sheet";
import {
  UTRACODE_PROVIDERS,
  useUtracodeAvailability,
  useUtracodeLibrary,
  useUtracodeRuns,
  useUtracodeWorkspaceChoice,
  workspaceChoice,
  type WorkspaceChoice,
} from "./use-utracode";

const NS = { ns: "utracode" } as const;

/** A workspace without its own flag follows the host default. */
export function isWorkspaceOptedIn(
  workspace: Pick<WorkspaceDescriptor, "metadata">,
  enabledByDefault = false,
): boolean {
  const choice = workspaceChoice(workspace.metadata);
  return choice === "inherit" ? enabledByDefault : choice === "on";
}

/**
 * The host's starting mode for a Main's UtraCode button, or undefined when the host cannot store one:
 * an older host lacks the feature flag or the snapshot field.
 * COMPAT(utracodeMainMode): added in v0.20.0, remove gate after 2027-06-08.
 */
export function hostMainModeChoice(
  supported: boolean,
  snapshotMode: UtracodeMainMode | undefined,
): UtracodeMainMode | undefined {
  return supported ? snapshotMode : undefined;
}

function useHostWorkspaces(serverId: string): WorkspaceDescriptor[] {
  const map = useSessionStore((state) => state.sessions[serverId]?.workspaces);
  return useMemo(() => (map ? [...map.values()] : []), [map]);
}

export function UtracodeSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation("utracode");
  const { connected, supported } = useUtracodeAvailability(serverId);
  if (!connected || !supported) {
    return (
      <SettingsSection title={t("section")}>
        <View style={settingsStyles.card} testID="host-utracode-unavailable">
          <View style={styles.emptyCard}>
            <Text style={styles.mutedText}>{connected ? t("unsupported") : t("disconnected")}</Text>
          </View>
        </View>
      </SettingsSection>
    );
  }
  return <UtracodeSectionBody serverId={serverId} />;
}

function UtracodeSectionBody({ serverId }: { serverId: string }) {
  const { t } = useTranslation("utracode");
  const workspaces = useHostWorkspaces(serverId);
  const cwd = workspaces[0]?.workspaceDirectory ?? null;
  const { snapshot, apply } = useUtracodeLibrary(serverId, cwd);
  // Absent on an older host, which has no default to set: it behaves as before (opt in per workspace).
  const enabledByDefault = snapshot.data?.enabledByDefault;
  const toggleDefault = useCallback(
    (enabled: boolean) => apply.mutate({ op: "set_enabled_by_default", enabled }),
    [apply],
  );
  const mainMode = hostMainModeChoice(
    useHostFeature(serverId, "utracodeMainMode"),
    snapshot.data?.mainMode,
  );
  const chooseMainMode = useCallback(
    (mode: UtracodeMainMode) => apply.mutate({ op: "set_main_mode", mode }),
    [apply],
  );
  const mainModeOptions = useMemo(
    () => [
      { value: "flexible" as const, label: t("mainMode.flexible") },
      { value: "workflow-first" as const, label: t("mainMode.workflowFirst") },
    ],
    [t],
  );
  return (
    <View testID="host-utracode">
      <SettingsSection title={t("section")}>
        <SettingsCard testID="host-utracode-workspaces">
          <SettingsRow label={t("workspaces.title")} hint={t("workspaces.hint")} />
          {enabledByDefault === undefined ? null : (
            <SettingsSwitch
              label={t("workspaces.default")}
              hint={t("workspaces.defaultHint")}
              value={enabledByDefault}
              onValueChange={toggleDefault}
              disabled={apply.isPending}
              testID="utracode-default"
            />
          )}
          {mainMode === undefined ? null : (
            <SettingsSelect
              label={t("mainMode.label")}
              hint={t("mainMode.hint")}
              value={mainMode}
              options={mainModeOptions}
              onValueChange={chooseMainMode}
              disabled={apply.isPending}
              testID="utracode-main-mode"
            />
          )}
          {workspaces.length === 0 ? (
            <SettingsRow label={t("workspaces.empty")} />
          ) : (
            workspaces.map((workspace) => (
              <WorkspaceOptInRow
                key={workspace.id}
                serverId={serverId}
                workspace={workspace}
                enabledByDefault={enabledByDefault ?? false}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>
      <ProvidersCard serverId={serverId} cwd={cwd} />
      <LibraryCard serverId={serverId} cwd={cwd} />
      <RunsCard serverId={serverId} workspaces={workspaces} />
    </View>
  );
}

function WorkspaceOptInRow({
  serverId,
  workspace,
  enabledByDefault,
}: {
  serverId: string;
  workspace: WorkspaceDescriptor;
  enabledByDefault: boolean;
}) {
  const { t } = useTranslation("utracode");
  const choose = useUtracodeWorkspaceChoice(serverId);
  const handleChange = useCallback(
    (choice: WorkspaceChoice) => choose.mutate({ workspaceId: workspace.id, choice }),
    [choose, workspace.id],
  );
  const options = useMemo(
    () => [
      {
        value: "inherit" as const,
        label: t("workspaces.inherit", { state: enabledByDefault ? t("on") : t("off") }),
      },
      { value: "on" as const, label: t("on") },
      { value: "off" as const, label: t("off") },
    ],
    [enabledByDefault, t],
  );
  return (
    <SettingsSelect
      label={workspace.title ?? workspace.name}
      hint={workspace.workspaceDirectory}
      value={workspaceChoice(workspace.metadata)}
      options={options}
      onValueChange={handleChange}
      disabled={choose.isPending}
      error={choose.isError ? t("workspaces.failed") : undefined}
      testID={`utracode-workspace-${workspace.id}`}
    />
  );
}

function ProvidersCard({ serverId, cwd }: { serverId: string; cwd: string | null }) {
  const { t } = useTranslation("utracode");
  const { snapshot, apply } = useUtracodeLibrary(serverId, cwd);
  const disabledList = snapshot.data?.disabledProviders;
  const disabled = useMemo(() => disabledList ?? [], [disabledList]);
  const toggle = useCallback(
    (provider: string, enabled: boolean) => {
      const next = enabled ? disabled.filter((id) => id !== provider) : [...disabled, provider];
      apply.mutate({ op: "set_disabled_providers", providers: next });
    },
    [apply, disabled],
  );
  return (
    <SettingsSection title={t("providers.title")}>
      <SettingsCard testID="host-utracode-providers">
        <SettingsRow label={t("providers.hint")} />
        {UTRACODE_PROVIDERS.map((provider) => (
          <ProviderRow
            key={provider}
            provider={provider}
            enabled={!disabled.includes(provider)}
            busy={apply.isPending || snapshot.data === undefined}
            onToggle={toggle}
          />
        ))}
        {apply.isError ? <SettingsRow label={t("providers.failed")} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function ProviderRow(props: {
  provider: string;
  enabled: boolean;
  busy: boolean;
  onToggle: (provider: string, enabled: boolean) => void;
}) {
  const { provider, onToggle } = props;
  const handleChange = useCallback(
    (next: boolean) => onToggle(provider, next),
    [onToggle, provider],
  );
  return (
    <SettingsSwitch
      label={provider}
      value={props.enabled}
      onValueChange={handleChange}
      disabled={props.busy}
      testID={`utracode-provider-${provider}`}
    />
  );
}

function LibraryCard({ serverId, cwd }: { serverId: string; cwd: string | null }) {
  const { t } = useTranslation("utracode");
  const { snapshot, apply, loadEntry } = useUtracodeLibrary(serverId, cwd);
  const [target, setTarget] = useState<EditorTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const entries = snapshot.data?.entries ?? [];
  const commands = snapshot.data?.commands ?? [];
  const skills = snapshot.data?.skills ?? [];
  return (
    <SettingsSection title={t("library.title")}>
      <SettingsCard testID="host-utracode-library">
        <SettingsRow label={t("library.hint")} />
        {snapshot.isError ? <SettingsRow label={t("library.loadFailed")} /> : null}
        {entries.length === 0 && !snapshot.isError ? (
          <SettingsRow label={t("library.empty")} />
        ) : null}
        {entries.map((entry) => (
          <EntryRow
            key={`${entry.kind}:${entry.id}`}
            kind={entry.kind}
            id={entry.id}
            title={entry.title}
            description={entry.error ?? entry.description}
            source={entry.source}
            overridesBundled={entry.overridesBundled}
            onOpen={setTarget}
          />
        ))}
        {commands.map((command) => (
          <ReadOnlyRow
            key={`command:${command.name}`}
            kind="command"
            name={`/${command.name}`}
            source={command.source}
            description={command.error ?? command.description}
          />
        ))}
        {skills.map((skill) => (
          <ReadOnlyRow
            key={`skill:${skill.name}`}
            kind="skill"
            name={skill.name}
            source={skill.source}
            description={skill.error ?? skill.description}
          />
        ))}
        <View style={styles.actions}>
          <NewEntryButton kind="agent" label={t("library.newAgent")} onOpen={setTarget} />
          <NewEntryButton kind="guide" label={t("library.newGuide")} onOpen={setTarget} />
          <NewEntryButton kind="script" label={t("library.newScript")} onOpen={setTarget} />
        </View>
      </SettingsCard>
      {target ? (
        <LibraryEntrySheet
          target={target}
          loadEntry={loadEntry}
          apply={apply}
          knownIds={entries.map((entry) => `${entry.kind}:${entry.id}`)}
          onClose={close}
        />
      ) : null}
    </SettingsSection>
  );
}

function EntryRow(props: {
  kind: "agent" | "guide" | "script";
  id: string;
  title: string;
  description: string;
  source: "repo" | "host" | "bundled";
  overridesBundled: boolean;
  onOpen: (target: EditorTarget) => void;
}) {
  const { t } = useTranslation("utracode");
  const { kind, id, source, onOpen } = props;
  const open = useCallback(() => onOpen({ kind, id, source }), [kind, id, source, onOpen]);
  const hint = [
    t(`library.kind.${kind}`, NS),
    t(`library.source.${source}`, NS),
    props.overridesBundled ? t("library.overrides") : null,
    props.description,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SettingsRow label={props.title} hint={hint} testID={`utracode-entry-${kind}-${id}`}>
      <Button variant="secondary" size="sm" onPress={open}>
        {t("library.open")}
      </Button>
    </SettingsRow>
  );
}

/** Commands and skills: listed with their layer, edited as files or through the agent tools. */
function ReadOnlyRow(props: {
  kind: "command" | "skill";
  name: string;
  source: "repo" | "host" | "bundled";
  description: string;
}) {
  const { t } = useTranslation("utracode");
  const hint = [
    t(`library.kind.${props.kind}`, NS),
    t(`library.source.${props.source}`, NS),
    props.description,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SettingsRow
      label={props.name}
      hint={hint}
      testID={`utracode-entry-${props.kind}-${props.name.replace(/^\//, "")}`}
    />
  );
}

function NewEntryButton(props: {
  kind: "agent" | "guide" | "script";
  label: string;
  onOpen: (target: EditorTarget) => void;
}) {
  const { kind, onOpen } = props;
  const open = useCallback(() => onOpen({ kind, id: null, source: null }), [kind, onOpen]);
  return (
    <Button variant="secondary" size="sm" onPress={open}>
      {props.label}
    </Button>
  );
}

function RunsCard({
  serverId,
  workspaces,
}: {
  serverId: string;
  workspaces: readonly WorkspaceDescriptor[];
}) {
  const { t } = useTranslation("utracode");
  const [selected, setSelected] = useState<string | null>(null);
  const workspaceId =
    selected ??
    workspaces.find((w) => workspaceChoice(w.metadata) === "on")?.id ??
    workspaces[0]?.id ??
    null;
  const { runs, resume } = useUtracodeRuns(serverId, workspaceId);
  const options = useMemo(
    () => workspaces.map((w) => ({ value: w.id, label: w.title ?? w.name })),
    [workspaces],
  );
  return (
    <SettingsSection title={t("runs.title")}>
      <SettingsCard testID="host-utracode-runs">
        <SettingsSelect
          label={t("runs.workspace")}
          hint={t("runs.hint")}
          value={workspaceId ?? ""}
          options={options}
          onValueChange={setSelected}
          disabled={options.length === 0}
        />
        {runs.isError ? <SettingsRow label={t("runs.loadFailed")} /> : null}
        {(runs.data ?? []).length === 0 && !runs.isError ? (
          <SettingsRow label={t("runs.empty")} />
        ) : null}
        {(runs.data ?? []).map((run) => (
          <RunRow
            key={run.runId}
            serverId={serverId}
            workspaceId={workspaceId ?? ""}
            run={run}
            resuming={resume.isPending && resume.variables?.runId === run.runId}
            failed={resume.isError && resume.variables?.runId === run.runId}
            onResume={resume.mutate}
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

/** Pulls the question strings out of a run's `decision`, whatever shape the script gave. */
export function decisionQuestions(decision: unknown): string[] {
  if (decision === undefined || decision === null) return [];
  const list = Array.isArray(decision) ? decision : [decision];
  return list.flatMap((item) => {
    if (typeof item === "string") return [item];
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const text = record.question ?? record.prompt ?? record.text;
      return typeof text === "string" ? [text] : [JSON.stringify(item)];
    }
    return [String(item)];
  });
}

function RunRow(props: {
  serverId: string;
  workspaceId: string;
  run: UtracodeRunSummary;
  resuming: boolean;
  failed: boolean;
  onResume: (input: { runId: string; decisions?: unknown }) => void;
}) {
  const { t } = useTranslation("utracode");
  const { run, serverId, workspaceId, onResume } = props;
  const [answer, setAnswer] = useState("");
  const questions = decisionQuestions(run.decision);
  const hasDecision = questions.length > 0;
  const resume = useCallback(() => {
    onResume(hasDecision ? { runId: run.runId, decisions: answer } : { runId: run.runId });
  }, [answer, hasDecision, onResume, run.runId]);
  const openCaller = useCallback(
    () => router.push(buildHostAgentDetailRoute(serverId, run.callerId, workspaceId)),
    [run.callerId, serverId, workspaceId],
  );
  const lastWorker = run.agentIds[run.agentIds.length - 1];
  const openWorker = useCallback(() => {
    if (lastWorker) router.push(buildHostAgentDetailRoute(serverId, lastWorker, workspaceId));
  }, [lastWorker, serverId, workspaceId]);
  const hint = [
    t(`runs.status.${run.status}`, NS),
    t("runs.agents", { count: run.agents }),
    run.error ?? null,
    ...(hasDecision ? [t("runs.decisionTitle"), ...questions] : []),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <SettingsRow
      label={run.workflow}
      hint={hint}
      error={props.failed ? t("runs.resumeFailed") : undefined}
      testID={`utracode-run-${run.runId}`}
    >
      <View style={styles.actions}>
        <Button variant="secondary" size="sm" onPress={openCaller}>
          {t("runs.openCaller")}
        </Button>
        {lastWorker ? (
          <Button variant="secondary" size="sm" onPress={openWorker}>
            {t("runs.openWorker")}
          </Button>
        ) : null}
        {run.resumable ? (
          <Button
            variant="default"
            size="sm"
            onPress={resume}
            loading={props.resuming}
            disabled={hasDecision && answer.trim() === ""}
          >
            {hasDecision ? t("runs.answerAndResume") : t("runs.resume")}
          </Button>
        ) : null}
      </View>
      {hasDecision ? <AnswerInput value={answer} onChange={setAnswer} /> : null}
    </SettingsRow>
  );
}

function AnswerInput({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { t } = useTranslation("utracode");
  return (
    <SettingsInput
      label={t("runs.answer")}
      initialValue={value}
      onChangeText={onChange}
      testID="utracode-run-answer"
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  emptyCard: { padding: theme.spacing[4] },
  mutedText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    padding: theme.spacing[2],
  },
}));
