import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { BotCopy } from "@/bot/bot-copy";
import type { NeedsYouReason, NeedsYouRow } from "@/bot/bot-needs-you";

/** Rows shown before "Show all"; the section stays a glance, not a second inbox. */
export const NEEDS_YOU_VISIBLE_ROWS = 5;

type NeedsYouCopy = BotCopy["needsYou"];

function reasonLabel(copy: NeedsYouCopy, reason: NeedsYouReason): string {
  if (reason === "permission") return copy.reasonPermission;
  if (reason === "error") return copy.reasonError;
  return copy.reasonFinished;
}

const NeedsYouRowView = memo(function NeedsYouRowView({
  row,
  copy,
  onOpen,
}: {
  row: NeedsYouRow;
  copy: NeedsYouCopy;
  onOpen: (row: NeedsYouRow) => void;
}): ReactElement {
  const handlePress = useCallback(() => onOpen(row), [onOpen, row]);
  const context = [row.hostLabel, row.workspaceLabel].filter(Boolean).join(" · ");
  return (
    <PressHighlight
      style={styles.row}
      onPress={handlePress}
      accessibilityRole="button"
      testID={`bot-needs-you-row-${row.key}`}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.title}
        </Text>
        <Text style={styles.rowContext} numberOfLines={1}>
          {context}
        </Text>
      </View>
      <Text style={reasonStyle(row.reason)} numberOfLines={1}>
        {reasonLabel(copy, row.reason)}
      </Text>
    </PressHighlight>
  );
});

function reasonStyle(reason: NeedsYouReason) {
  if (reason === "permission") return styles.reasonPermission;
  if (reason === "error") return styles.reasonError;
  return styles.reasonFinished;
}

/**
 * The agents across all hosts that wait for the user, at the top of the Bot screen. Hidden when
 * empty; past a handful of rows it shows the first few and a "Show all" toggle, and the header
 * folds the whole list away.
 */
export function NeedsYouSection({
  rows,
  copy,
  onOpen,
  column = false,
}: {
  rows: readonly NeedsYouRow[];
  copy: NeedsYouCopy;
  onOpen: (row: NeedsYouRow) => void;
  /** Drawn in the Việc column, at the width of the column, instead of centered above the chat. */
  column?: boolean;
}): ReactElement | null {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const toggleCollapsed = useCallback(() => setCollapsed((value) => !value), []);
  const toggleShowAll = useCallback(() => setShowAll((value) => !value), []);
  const visible = useMemo(
    () => (showAll ? rows : rows.slice(0, NEEDS_YOU_VISIBLE_ROWS)),
    [rows, showAll],
  );
  if (rows.length === 0) return null;
  const canExpand = rows.length > NEEDS_YOU_VISIBLE_ROWS;

  return (
    <View style={[styles.section, column && styles.sectionColumn]} testID="bot-needs-you">
      <PressHighlight
        style={styles.header}
        onPress={toggleCollapsed}
        accessibilityRole="button"
        accessibilityLabel={collapsed ? copy.expand : copy.collapse}
        testID="bot-needs-you-header"
      >
        <Text style={styles.headerTitle}>{copy.title}</Text>
        <Text style={styles.headerCount}>{rows.length}</Text>
      </PressHighlight>
      {collapsed ? null : (
        <View style={styles.list}>
          {visible.map((row) => (
            <NeedsYouRowView key={row.key} row={row} copy={copy} onOpen={onOpen} />
          ))}
          {canExpand ? (
            <Button variant="ghost" size="sm" onPress={toggleShowAll} testID="bot-needs-you-toggle">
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
  reasonPermission: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  reasonError: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  reasonFinished: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
