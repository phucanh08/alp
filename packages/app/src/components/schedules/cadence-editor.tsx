import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@alp/protocol/schedule/types";
import type { ControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { normalizeScheduleFormCadence } from "@/schedules/schedule-cadence-options";
import {
  FREQUENCY_KINDS,
  changeFrequencyKind,
  dayOfMonthKey,
  formatTime24,
  frequencyToCron,
  parseFrequency,
  parseTime24,
  type ScheduleFrequency,
  type ScheduleFrequencyKind,
} from "@/schedules/schedule-frequency";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { describeCron, validateCron } from "@/utils/schedule-format";

type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

export interface CadenceEditorProps {
  value: ScheduleCadence;
  onChange: (next: ScheduleCadence) => void;
  error?: string;
  size?: ControlSize;
}

const frequencyKeys = {
  hourly: "schedules.hour",
  daily: "schedules.daily",
  weekdays: "schedules.weekdays",
  weekly: "providerUsage.labels.weekly",
  monthly: "providerUsage.labels.monthly",
  custom: "schedules.custom",
} as const;

const weekdayKeys = [
  "schedules.sunday",
  "schedules.monday",
  "schedules.tuesday",
  "schedules.wednesday",
  "schedules.thursday",
  "schedules.friday",
  "schedules.saturday",
] as const;

const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, index) => index + 1);

function buildCronCadence(expression: string, timezone: string): CronCadence {
  return { type: "cron", expression, timezone };
}

function timeTextOf(frequency: ScheduleFrequency): string {
  if (frequency.kind === "hourly" || frequency.kind === "custom") {
    return "09:00";
  }
  return formatTime24(frequency.hour, frequency.minute);
}

function withTime(
  frequency: ScheduleFrequency,
  time: { hour: number; minute: number },
): ScheduleFrequency {
  switch (frequency.kind) {
    case "hourly":
    case "custom":
      return frequency;
    default:
      return { ...frequency, hour: time.hour, minute: time.minute };
  }
}

/**
 * The Trigger row: a frequency (Hourly, Daily, Weekdays, Weekly, Monthly) with
 * its day and time pickers, or a raw cron under "Custom cron". The editor owns
 * the picker state and emits cron; an invalid time emits an empty expression so
 * the form's cron validation blocks submit.
 */
export function CadenceEditor({ value, onChange, error, size = "md" }: CadenceEditorProps) {
  const { t } = useTranslation();
  const kindOptions = useMemo<SelectFieldOption<ScheduleFrequencyKind>[]>(
    () =>
      FREQUENCY_KINDS.map((kind) => ({
        id: kind,
        value: kind,
        label: t(frequencyKeys[kind]),
        testID: `schedule-frequency-${kind}`,
      })),
    [t],
  );
  const weekdayOptions = useMemo<SelectFieldOption<number>[]>(
    () =>
      [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
        id: String(weekday),
        value: weekday,
        label: t(weekdayKeys[weekday]!),
        testID: `schedule-weekday-${weekday}`,
      })),
    [t],
  );
  const dayOfMonthOptions = useMemo<SelectFieldOption<number>[]>(
    () =>
      DAYS_OF_MONTH.map((day) => ({
        id: String(day),
        value: day,
        label: t(dayOfMonthKey(day), { day }),
        testID: `schedule-day-${day}`,
      })),
    [t],
  );
  const deviceTimeZone = useMemo(getDeviceTimeZone, []);
  // The editor is keyed per open form, so the incoming value only seeds it;
  // later values are echoes of its own output.
  const [initial] = useState(() => normalizeScheduleFormCadence(value, deviceTimeZone));
  const timezone = initial.timezone ?? deviceTimeZone;
  const [frequency, setFrequency] = useState<ScheduleFrequency>(() =>
    parseFrequency(initial.expression),
  );
  const [timeText, setTimeText] = useState(() => timeTextOf(parseFrequency(initial.expression)));
  const [timeResetKey, setTimeResetKey] = useState(0);
  const timeValid = parseTime24(timeText) !== null;

  const emit = useCallback(
    (next: ScheduleFrequency, nextTimeValid: boolean) => {
      setFrequency(next);
      const expression =
        nextTimeValid || next.kind === "hourly" || next.kind === "custom"
          ? frequencyToCron(next)
          : "";
      onChange(buildCronCadence(expression.trim(), timezone));
    },
    [onChange, timezone],
  );

  const handleKindChange = useCallback(
    (kind: ScheduleFrequencyKind) => {
      const next = changeFrequencyKind(frequency, kind);
      if (frequency.kind === "hourly" || frequency.kind === "custom") {
        setTimeText(timeTextOf(next));
        setTimeResetKey((key) => key + 1);
        emit(next, true);
        return;
      }
      emit(next, timeValid);
    },
    [emit, frequency, timeValid],
  );

  const handleWeekdayChange = useCallback(
    (weekday: number) => {
      if (frequency.kind === "weekly") {
        emit({ ...frequency, weekday }, timeValid);
      }
    },
    [emit, frequency, timeValid],
  );

  const handleDayOfMonthChange = useCallback(
    (dayOfMonth: number) => {
      if (frequency.kind === "monthly") {
        emit({ ...frequency, dayOfMonth }, timeValid);
      }
    },
    [emit, frequency, timeValid],
  );

  const handleTimeChange = useCallback(
    (text: string) => {
      setTimeText(text);
      const time = parseTime24(text);
      emit(time ? withTime(frequency, time) : frequency, time !== null);
    },
    [emit, frequency],
  );

  const handleCronChange = useCallback(
    (text: string) => {
      emit({ kind: "custom", expression: text.trim() }, true);
    },
    [emit],
  );

  const kindDisplay = useMemo(
    () => ({ label: t(frequencyKeys[frequency.kind]) }),
    [frequency.kind, t],
  );
  const weekdayDisplay = useMemo(
    () => (frequency.kind === "weekly" ? { label: t(weekdayKeys[frequency.weekday]!) } : null),
    [frequency, t],
  );
  const dayOfMonthDisplay = useMemo(
    () =>
      frequency.kind === "monthly"
        ? { label: t(dayOfMonthKey(frequency.dayOfMonth), { day: frequency.dayOfMonth }) }
        : null,
    [frequency, t],
  );

  const showsTime = frequency.kind !== "hourly" && frequency.kind !== "custom";
  let feedback: ReactNode = null;
  if (showsTime && !timeValid) {
    feedback = <Text style={styles.error}>{t("schedules.invalidTime")}</Text>;
  } else if (frequency.kind === "custom") {
    const cronError = error ?? validateCron(frequency.expression);
    if (cronError) {
      feedback = <Text style={styles.error}>{cronError}</Text>;
    } else {
      const preview = describeCron(buildCronCadence(frequency.expression, timezone));
      feedback = preview ? <Text style={styles.hint}>{preview}</Text> : null;
    }
  }

  return (
    <Field label={t("schedules.cadence")}>
      <View style={styles.stack}>
        <View style={styles.row}>
          <View style={styles.kindSlot}>
            <SelectField
              label={t("schedules.cadence")}
              value={frequency.kind}
              selectedDisplay={kindDisplay}
              options={kindOptions}
              onChange={handleKindChange}
              placeholder={t("schedules.cadence")}
              emptyText={t("schedules.noCadences")}
              searchable={false}
              title={t("schedules.cadence")}
              size={size}
              triggerTestID="schedule-frequency-trigger"
              field={false}
            />
          </View>
          {frequency.kind === "weekly" ? (
            <View style={styles.daySlot}>
              <SelectField
                label={t("schedules.dayOfWeek")}
                value={frequency.weekday}
                selectedDisplay={weekdayDisplay}
                options={weekdayOptions}
                onChange={handleWeekdayChange}
                placeholder={t("schedules.day")}
                emptyText={t("schedules.noDays")}
                searchable={false}
                title={t("schedules.dayOfWeek")}
                size={size}
                triggerTestID="schedule-weekday-trigger"
                field={false}
              />
            </View>
          ) : null}
          {frequency.kind === "monthly" ? (
            <View style={styles.daySlot}>
              <SelectField
                label={t("schedules.dayOfMonth")}
                value={frequency.dayOfMonth}
                selectedDisplay={dayOfMonthDisplay}
                options={dayOfMonthOptions}
                onChange={handleDayOfMonthChange}
                placeholder={t("schedules.day")}
                emptyText={t("schedules.noDays")}
                searchable={false}
                title={t("schedules.dayOfMonth")}
                size={size}
                triggerTestID="schedule-day-of-month-trigger"
                field={false}
              />
            </View>
          ) : null}
          {showsTime ? (
            <View style={styles.timeSlot}>
              <FormTextInput
                size={size}
                testID="schedule-time-input"
                accessibilityLabel={t("schedules.time")}
                initialValue={timeText}
                resetKey={`schedule-time-${timeResetKey}`}
                onChangeText={handleTimeChange}
                placeholder="09:00"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                monospace
              />
            </View>
          ) : null}
        </View>
        {frequency.kind === "custom" ? (
          <FormTextInput
            size={size}
            testID="cadence-cron-expression"
            accessibilityLabel={t("schedules.cron")}
            initialValue={frequency.expression}
            onChangeText={handleCronChange}
            placeholder="0 9 * * *"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            monospace
          />
        ) : null}
        {feedback}
      </View>
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  kindSlot: {
    flexGrow: 1,
    flexBasis: 140,
    minWidth: 140,
  },
  daySlot: {
    flexGrow: 1,
    flexBasis: 140,
    minWidth: 120,
  },
  timeSlot: {
    width: 96,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.palette.red[300],
  },
}));
