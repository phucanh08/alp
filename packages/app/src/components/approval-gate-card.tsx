import { useCallback, type ReactNode } from "react";
import { Text, View } from "react-native";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import { StyleSheet } from "react-native-unistyles";
import type { AgentPermissionAction } from "@alp/protocol/agent-types";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";

// Layout follows the TavrixUI "approval-gates" design read through the alp-design MCP
// (scripts/design-mcp): a status pill in words, what happens as the headline, why in one line,
// the data it acts on in a well, then a quiet Deny next to a solid Allow.

function actionTestId(action: AgentPermissionAction): string {
  if (action.behavior === "deny") return "permission-request-deny";
  if (action.id === "accept" || action.id === "implement") return "permission-request-accept";
  return `permission-request-action-${action.id}`;
}

interface ApprovalGateActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  onPress: (action: AgentPermissionAction) => void;
}

function ApprovalGateActionButton({
  action,
  isRespondingAction,
  isResponding,
  onPress,
}: ApprovalGateActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  return (
    <Button
      testID={actionTestId(action)}
      variant={action.variant === "primary" ? "default" : "ghost"}
      leftIcon={action.behavior === "allow" ? Check : X}
      loading={isRespondingAction}
      disabled={isResponding}
      onPress={handlePress}
      style={styles.action}
      textStyle={styles.actionLabel}
    >
      {action.label}
    </Button>
  );
}

export interface ApprovalGateActionsProps {
  actions: AgentPermissionAction[];
  respondingActionId: string | null;
  isResponding: boolean;
  onAction: (action: AgentPermissionAction) => void;
}

export function ApprovalGateActions({
  actions,
  respondingActionId,
  isResponding,
  onAction,
}: ApprovalGateActionsProps) {
  return (
    <View style={styles.actions} testID="permission-request-question">
      {actions.map((action) => (
        <ApprovalGateActionButton
          key={action.id}
          action={action}
          isRespondingAction={respondingActionId === action.id}
          isResponding={isResponding}
          onPress={onAction}
        />
      ))}
    </View>
  );
}

export interface ApprovalGateCardProps {
  /** Status in words ("Permission Required"); the amber tint never carries it alone. */
  status: string;
  title: string;
  description?: string;
  /** The data the request acts on, rendered in a well under the reason. */
  details?: ReactNode;
  children?: ReactNode;
  testID?: string;
}

export function ApprovalGateCard({
  status,
  title,
  description,
  details,
  children,
  testID = "permission-request-card",
}: ApprovalGateCardProps) {
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel={title}
      testID={testID}
      style={styles.card}
    >
      <View style={styles.pill} testID="permission-request-status">
        <View style={styles.pillDot} />
        <Text style={styles.pillText}>{status}</Text>
      </View>
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {details ? <View style={styles.well}>{details}</View> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  pill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    height: 20,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.statusWarningTint,
  },
  pillDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.statusWarning,
  },
  pillText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.statusWarning,
  },
  title: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 22,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    color: theme.colors.foregroundMuted,
  },
  well: {
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  // Providers can forward a multiple-choice question as actions that read "label - description".
  // Capped at the row width, a long label wraps inside its button instead of running past the
  // card; the icon's slot does not shrink, so it keeps its size beside the wrapped label.
  action: {
    maxWidth: "100%",
  },
  actionLabel: {
    flexShrink: 1,
    // A path or a command has no space to break at.
    ...(isWeb ? { overflowWrap: "anywhere" as const } : null),
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
}));
