import { useMemo, type ReactElement } from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import X from "lucide-react-native/icons/x";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { Pill, PILL_ICON_SIZE } from "@/components/ui/pill";

const ThemedX = withUnistyles(X);

/**
 * Above the message box: which task the next message answers. It is the composer's own pill, so it
 * has the pill's height; pressing it drops the reply.
 */
export function BotReplyChip({
  label,
  removeLabel,
  onRemove,
}: {
  label: string;
  removeLabel: string;
  onRemove: () => void;
}): ReactElement {
  const trailing = useMemo(
    () => <ThemedX size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />,
    [],
  );
  return (
    <Pill
      label={label}
      trailing={trailing}
      onPress={onRemove}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${removeLabel}`}
      style={styles.chip}
      testID="bot-reply-chip"
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  chip: { alignSelf: "flex-start", maxWidth: "100%", marginBottom: theme.spacing[2] },
}));
