import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@alp/protocol/schedule/types";
import type { ControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { normalizeScheduleFormCadence } from "@/schedules/schedule-cadence-options";
import {
  FREQUENCY_KIND_OPTIONS,
  WEEKDAY_NAMES,
  changeFrequencyKind,
  formatTime24,
  frequencyKindLabel,
  frequencyToCron,
  ordinal,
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

const KIND_OPTIONS: SelectFieldOption<ScheduleFrequencyKind>[] = FREQUENCY_KIND_OPTIONS.map(
  (option) => ({
    id: option.kind,
    value: option.kind,
    label: option.label,
    testID: `schedule-frequency-${option.kind}`,
  }),
);

const WEEKDAY_OPTIONS: SelectFieldOption<number>[] = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({
  id: String(weekday),
  value: weekday,
  label: WEEKDAY_NAMES[weekday] ?? String(weekday),
  testID: `schedule-weekday-${weekday}`,
}));

const DAY_OF_MONTH_OPTIONS: SelectFieldOption<number>[] = Array.from({ length: 31 }, (_, index) => {
  const day = index + 1;
  return { id: String(day), value: day, label: ordinal(day), testID: `schedule-day-${day}` };
});

const INVALID_TIME_MESSAGE = "Enter a time like 09:00";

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

  const kindDisplay = useMemo(() => ({ label: frequencyKindLabel(frequency.kind) }), [frequency]);
  const weekdayDisplay = useMemo(
    () => (frequency.kind === "weekly" ? { label: WEEKDAY_NAMES[frequency.weekday] ?? "" } : null),
    [frequency],
  );
  const dayOfMonthDisplay = useMemo(
    () => (frequency.kind === "monthly" ? { label: ordinal(frequency.dayOfMonth) } : null),
    [frequency],
  );

  const showsTime = frequency.kind !== "hourly" && frequency.kind !== "custom";
  let feedback: ReactNode = null;
  if (showsTime && !timeValid) {
    feedback = <Text style={styles.error}>{INVALID_TIME_MESSAGE}</Text>;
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
    <Field label="Repeats">
      <View style={styles.stack}>
        <View style={styles.row}>
          <View style={styles.kindSlot}>
            <SelectField
              label="Frequency"
              value={frequency.kind}
              selectedDisplay={kindDisplay}
              options={KIND_OPTIONS}
              onChange={handleKindChange}
              placeholder="Frequency"
              emptyText="No frequencies"
              searchable={false}
              title="Frequency"
              size={size}
              triggerTestID="schedule-frequency-trigger"
              field={false}
            />
          </View>
          {frequency.kind === "weekly" ? (
            <View style={styles.daySlot}>
              <SelectField
                label="Day of week"
                value={frequency.weekday}
                selectedDisplay={weekdayDisplay}
                options={WEEKDAY_OPTIONS}
                onChange={handleWeekdayChange}
                placeholder="Day"
                emptyText="No days"
                searchable={false}
                title="Day of week"
                size={size}
                triggerTestID="schedule-weekday-trigger"
                field={false}
              />
            </View>
          ) : null}
          {frequency.kind === "monthly" ? (
            <View style={styles.daySlot}>
              <SelectField
                label="Day of month"
                value={frequency.dayOfMonth}
                selectedDisplay={dayOfMonthDisplay}
                options={DAY_OF_MONTH_OPTIONS}
                onChange={handleDayOfMonthChange}
                placeholder="Day"
                emptyText="No days"
                searchable={false}
                title="Day of month"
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
                accessibilityLabel="Time"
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
            accessibilityLabel="Cron expression"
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
