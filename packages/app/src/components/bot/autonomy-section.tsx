import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { BotCopy } from "@/bot/bot-copy";
import {
  AUTONOMY_EXPIRY_OPTIONS,
  type AutonomyExpiryId,
  type AutonomyGrantRow,
  type AutonomyProjectChoice,
} from "@/bot/bot-autonomy";

type AutonomyCopy = BotCopy["autonomy"];

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

const GrantRowView = memo(function GrantRowView({
  row,
  copy,
  onRevoke,
}: {
  row: AutonomyGrantRow;
  copy: AutonomyCopy;
  onRevoke: (id: string) => Promise<void>;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const handleRevoke = useCallback(() => {
    setBusy(true);
    void onRevoke(row.id).finally(() => setBusy(false));
  }, [onRevoke, row.id]);
  return (
    <View style={styles.row} testID={`bot-autonomy-row-${row.id}`}>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.name}
        </Text>
        <Text style={styles.rowContext} numberOfLines={1}>
          {`${row.hostLabel} · ${copy.since(formatDate(row.createdAt))} · ${copy.expires(
            row.expiresAt ? formatDate(row.expiresAt) : null,
          )}`}
        </Text>
      </View>
      <Button
        variant="outline"
        size="sm"
        onPress={handleRevoke}
        disabled={busy}
        testID={`bot-autonomy-revoke-${row.id}`}
      >
        {busy ? copy.revoking : copy.revoke}
      </Button>
    </View>
  );
});

const ProjectOption = memo(function ProjectOption({
  choice,
  selected,
  onSelect,
}: {
  choice: AutonomyProjectChoice;
  selected: boolean;
  onSelect: (key: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(choice.key), [onSelect, choice.key]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  return (
    <PressHighlight
      style={selected ? styles.optionSelected : styles.option}
      onPress={handlePress}
      accessibilityRole="radio"
      accessibilityState={accessibilityState}
      testID={`bot-autonomy-project-${choice.key}`}
    >
      <Text style={styles.rowTitle} numberOfLines={1}>
        {choice.name}
      </Text>
      <Text style={styles.rowContext} numberOfLines={1}>
        {`${choice.hostLabel} · ${choice.directory}`}
      </Text>
    </PressHighlight>
  );
});

const ExpiryOption = memo(function ExpiryOption({
  id,
  label,
  selected,
  onSelect,
}: {
  id: AutonomyExpiryId;
  label: string;
  selected: boolean;
  onSelect: (id: AutonomyExpiryId) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(id), [onSelect, id]);
  return (
    <Button
      variant={selected ? "default" : "outline"}
      size="sm"
      onPress={handlePress}
      testID={`bot-autonomy-expiry-${id}`}
    >
      {label}
    </Button>
  );
});

function GrantDialog({
  visible,
  copy,
  projects,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  copy: AutonomyCopy;
  projects: readonly AutonomyProjectChoice[];
  onClose: () => void;
  onConfirm: (input: {
    serverId: string;
    directory: string;
    expiresInMs: number | null;
  }) => Promise<boolean>;
}): ReactElement {
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<AutonomyExpiryId>("week");
  const [pending, setPending] = useState(false);
  const header = useMemo<SheetHeader>(() => ({ title: copy.dialogTitle }), [copy.dialogTitle]);
  const selected = projects.find((project) => project.key === projectKey) ?? null;
  const expiryLabels: Record<AutonomyExpiryId, string> = {
    week: copy.durationWeek,
    day: copy.durationDay,
    never: copy.durationNever,
  };

  const handleConfirm = useCallback(async () => {
    if (!selected || pending) return;
    const option = AUTONOMY_EXPIRY_OPTIONS.find((candidate) => candidate.id === expiry);
    setPending(true);
    const ok = await onConfirm({
      serverId: selected.serverId,
      directory: selected.directory,
      expiresInMs: option?.ms ?? null,
    });
    setPending(false);
    if (ok) {
      setProjectKey(null);
      onClose();
    }
  }, [selected, pending, expiry, onConfirm, onClose]);
  const handleConfirmPress = useCallback(() => void handleConfirm(), [handleConfirm]);

  return (
    <AdaptiveModalSheet
      visible={visible}
      onClose={onClose}
      header={header}
      testID="bot-autonomy-dialog"
    >
      <View style={styles.dialogBody}>
        <Text style={styles.rowContext}>{copy.dialogIntro}</Text>
        <Text style={styles.label}>{copy.projectLabel}</Text>
        {projects.length === 0 ? (
          <Text style={styles.rowContext}>{copy.noProjects}</Text>
        ) : (
          <View style={styles.list}>
            {projects.map((choice) => (
              <ProjectOption
                key={choice.key}
                choice={choice}
                selected={choice.key === projectKey}
                onSelect={setProjectKey}
              />
            ))}
          </View>
        )}
        <Text style={styles.label}>{copy.durationLabel}</Text>
        <View style={styles.choiceRow}>
          {AUTONOMY_EXPIRY_OPTIONS.map((option) => (
            <ExpiryOption
              key={option.id}
              id={option.id}
              label={expiryLabels[option.id]}
              selected={option.id === expiry}
              onSelect={setExpiry}
            />
          ))}
        </View>
        <Text style={styles.label}>{copy.allowedTitle}</Text>
        {copy.allowed.map((line) => (
          <Text key={line} style={styles.bullet}>{`• ${line}`}</Text>
        ))}
        <Text style={styles.label}>{copy.excludedTitle}</Text>
        {copy.excluded.map((line) => (
          <Text key={line} style={styles.bullet}>{`• ${line}`}</Text>
        ))}
        <View style={styles.actions}>
          <Button variant="secondary" style={styles.actionButton} onPress={onClose}>
            {copy.cancel}
          </Button>
          <Button
            variant="default"
            style={styles.actionButton}
            onPress={handleConfirmPress}
            disabled={!selected || pending}
            testID="bot-autonomy-confirm"
          >
            {copy.confirm}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

/**
 * Lists the projects the user lets the Bot handle without a prompt per step, with a revoke on each,
 * and a button that opens the confirm dialog. The dialog's Grant button is the only thing that
 * creates a grant; the Bot has no way to open it.
 */
export function AutonomySection({
  rows,
  projects,
  copy,
  error,
  onGrant,
  onRevoke,
  column = false,
}: {
  /** Drawn in the Việc column, at the width of the column, instead of centered above the chat. */
  column?: boolean;
  rows: readonly AutonomyGrantRow[];
  projects: readonly AutonomyProjectChoice[];
  copy: AutonomyCopy;
  error: string | null;
  onGrant: (input: {
    serverId: string;
    directory: string;
    expiresInMs: number | null;
  }) => Promise<boolean>;
  onRevoke: (id: string) => Promise<void>;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const openDialog = useCallback(() => setOpen(true), []);
  const closeDialog = useCallback(() => setOpen(false), []);
  return (
    <View style={[styles.section, column && styles.sectionColumn]} testID="bot-autonomy">
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{copy.title}</Text>
        <Button variant="outline" size="sm" onPress={openDialog} testID="bot-autonomy-grant">
          {copy.grant}
        </Button>
      </View>
      {rows.length === 0 ? <Text style={styles.rowContext}>{copy.intro}</Text> : null}
      {rows.length > 0 ? (
        <View style={styles.list}>
          {rows.map((row) => (
            <GrantRowView key={row.id} row={row} copy={copy} onRevoke={onRevoke} />
          ))}
        </View>
      ) : null}
      {error ? (
        <Text style={styles.error} testID="bot-autonomy-error">
          {copy.failed(error)}
        </Text>
      ) : null}
      <GrantDialog
        visible={open}
        copy={copy}
        projects={projects}
        onClose={closeDialog}
        onConfirm={onGrant}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: {
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[3],
    gap: theme.spacing[2],
  },
  sectionColumn: {
    maxWidth: "100%",
    alignSelf: "stretch",
    paddingHorizontal: theme.spacing[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  headerTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  list: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  rowContext: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  option: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  optionSelected: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    backgroundColor: theme.colors.surface2,
  },
  dialogBody: { gap: theme.spacing[2], paddingBottom: theme.spacing[2] },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    marginTop: theme.spacing[2],
  },
  bullet: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  actions: { flexDirection: "row", gap: theme.spacing[2], marginTop: theme.spacing[3] },
  actionButton: { flex: 1 },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
