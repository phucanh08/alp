import Clock from "lucide-react-native/icons/clock";
import FlaskConical from "lucide-react-native/icons/flask-conical";
import GitPullRequest from "lucide-react-native/icons/git-pull-request";
import ListChecks from "lucide-react-native/icons/list-checks";
import Package from "lucide-react-native/icons/package";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Sunrise from "lucide-react-native/icons/sunrise";
import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { describeFrequency, parseFrequency } from "@/schedules/schedule-frequency";
import {
  SCHEDULE_TEMPLATES,
  scheduleTemplateDescription,
  scheduleTemplateName,
  type ScheduleTemplate,
  type ScheduleTemplateIcon,
} from "@/schedules/schedule-templates";
import type { Theme } from "@/styles/theme";

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const ThemedClock = withUnistyles(Clock);

const TEMPLATE_ICONS: Record<ScheduleTemplateIcon, typeof ThemedClock> = {
  standup: withUnistyles(Sunrise),
  "pull-request": withUnistyles(GitPullRequest),
  tests: withUnistyles(FlaskConical),
  changelog: withUnistyles(ListChecks),
  dependencies: withUnistyles(Package),
  security: withUnistyles(ShieldCheck),
};

/**
 * Template cards in two columns (one on a phone): an icon, the name, what it
 * does, and when it repeats. Picking one opens the New schedule form prefilled.
 */
export function ScheduleTemplatesGrid({
  onPick,
}: {
  onPick: (template: ScheduleTemplate) => void;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const cellStyle = isCompact ? styles.cellCompact : styles.cellWide;
  return (
    <View style={styles.grid} testID="schedule-templates">
      {SCHEDULE_TEMPLATES.map((template) => (
        <View key={template.id} style={cellStyle}>
          <TemplateCard template={template} onPick={onPick} />
        </View>
      ))}
    </View>
  );
}

function TemplateCard({
  template,
  onPick,
}: {
  template: ScheduleTemplate;
  onPick: (template: ScheduleTemplate) => void;
}): ReactElement {
  const { t } = useTranslation();
  const Icon = TEMPLATE_ICONS[template.icon];
  const name = scheduleTemplateName(template);
  const handlePress = useCallback(() => onPick(template), [onPick, template]);
  const repeats = describeFrequency(parseFrequency(template.expression)) ?? template.expression;
  return (
    <PressHighlight
      onPress={handlePress}
      style={styles.card}
      highlightStyle={styles.cardPressed}
      accessibilityRole="button"
      accessibilityLabel={t("schedules.useTemplate", { name })}
      testID={`schedule-template-${template.id}`}
    >
      <View style={styles.iconBox}>
        <Icon size={16} uniProps={mutedColorMapping} />
      </View>
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.description} numberOfLines={2}>
          {scheduleTemplateDescription(template)}
        </Text>
        <View style={styles.repeats}>
          <ThemedClock size={12} uniProps={mutedColorMapping} />
          <Text style={styles.repeatsText}>{repeats}</Text>
        </View>
      </View>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginHorizontal: -theme.spacing[2],
  },
  cellCompact: {
    width: "100%",
    padding: theme.spacing[1],
  },
  cellWide: {
    width: "50%",
    padding: theme.spacing[1],
  },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  cardPressed: {
    backgroundColor: theme.colors.surface2,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  repeats: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginTop: theme.spacing[1],
  },
  repeatsText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
