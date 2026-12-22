import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { BotCopy } from "@/bot/bot-copy";
import type { WorkingRow, WorkingStatus } from "@/bot/bot-working";

/** Rows shown before "Show all"; the section stays a glance. */
export const WORKING_VISIBLE_ROWS = 5;

type WorkingCopy = BotCopy["working"];

function statusLabel(copy: WorkingCopy, status: WorkingStatus): string {
  if (status === "waiting") return copy.statusWaiting;
  if (status === "error") return copy.statusError;
  if (status === "running") return copy.statusRunning;
  return copy.statusDone;
}

const WorkingRowView = memo(function WorkingRowView({
  row,
  copy,
  onOpen,
}: {
  row: WorkingRow;
  copy: WorkingCopy;
  onOpen: (row: WorkingRow) => void;
}): ReactElement {
  const handlePress = useCallback(() => onOpen(row), [onOpen, row]);
  const context = [row.hostLabel, row.workspaceLabel].filter(Boolean).join(" · ");
  return (
    <PressHighlight
      style={styles.row}
      onPress={handlePress}
      accessibilityRole="button"
      testID={`bot-working-row-${row.key}`}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.title}
        </Text>
        <Text style={styles.rowContext} numberOfLines={1}>
          {context}
        </Text>
      </View>
      <Text style={statusStyle(row.status)} numberOfLines={1}>
        {statusLabel(copy, row.status)}
      </Text>
    </PressHighlight>
  );
});

function statusStyle(status: WorkingStatus) {
  if (status === "waiting") return styles.statusWaiting;
  if (status === "error") return styles.statusError;
  return styles.statusMuted;
}

/**
 * The workers the Bot started, across all hosts, under "Needs you" on the Bot screen. Hidden when
 * empty; past a handful of rows it shows the first few and a "Show all" toggle, and the header
 * folds the whole list away.
 */
export function WorkingSection({
  rows,
  copy,
  onOpen,
  column = false,
}: {
  rows: readonly WorkingRow[];
  copy: WorkingCopy;
  onOpen: (row: WorkingRow) => void;
  /** Drawn in the Việc column, at the width of the column, instead of centered above the chat. */
  column?: boolean;
}): ReactElement | null {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const toggleCollapsed = useCallback(() => setCollapsed((value) => !value), []);
  const toggleShowAll = useCallback(() => setShowAll((value) => !value), []);
  const visible = useMemo(
    () => (showAll ? rows : rows.slice(0, WORKING_VISIBLE_ROWS)),
    [rows, showAll],
  );
  if (rows.length === 0) return null;
  const canExpand = rows.length > WORKING_VISIBLE_ROWS;

  return (
    <View style={[styles.section, column && styles.sectionColumn]} testID="bot-working">
      <PressHighlight
        style={styles.header}
        onPress={toggleCollapsed}
        accessibilityRole="button"
        accessibilityLabel={collapsed ? copy.expand : copy.collapse}
        testID="bot-working-header"
      >
        <Text style={styles.headerTitle}>{copy.title}</Text>
        <Text style={styles.headerCount}>{rows.length}</Text>
      </PressHighlight>
      {collapsed ? null : (
        <View style={styles.list}>
          {visible.map((row) => (
            <WorkingRowView key={row.key} row={row} copy={copy} onOpen={onOpen} />
          ))}
          {canExpand ? (
            <Button variant="ghost" size="sm" onPress={toggleShowAll} testID="bot-working-toggle">
              {showAll ? copy.showLess : copy.showAll(rows.length)}
            </Button>
          ) : null}
        </View>
      )}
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
  },
  sectionColumn: {
    maxWidth: "100%",
    alignSelf: "stretch",
    paddingHorizontal: theme.spacing[3],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  headerTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  headerCount: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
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
  statusWaiting: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  statusError: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  statusMuted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
