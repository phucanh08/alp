import { type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import X from "lucide-react-native/icons/x";
import { AppearanceText as Text } from "@/appearance/text";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ICON_SIZE } from "@/styles/theme";

const ThemedX = withUnistyles(X);

/** Above the message box: which task the next message answers, with a way to drop it. */
export function BotReplyChip({
  label,
  removeLabel,
  onRemove,
}: {
  label: string;
  removeLabel: string;
  onRemove: () => void;
}): ReactElement {
  return (
    <View style={styles.row} testID="bot-reply-chip">
      <View style={styles.chip}>
        <Text style={styles.label} numberOfLines={1} testID="bot-reply-chip-label">
          {label}
        </Text>
        <ToolbarButton
          label={removeLabel}
          compact
          onPress={onRemove}
          testID="bot-reply-chip-remove"
        >
          <ThemedX size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", paddingBottom: theme.spacing[2] },
  chip: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  label: { flexShrink: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
