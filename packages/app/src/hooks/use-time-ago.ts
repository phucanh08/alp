import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { subscribeToRelativeTimeTick, type TickResolution } from "@/utils/relative-time-ticker";
import { describeCompactTimeAgo, describeTimeAgo, type RelativeTimeLabel } from "@/utils/time";

/** A prose relative timestamp ("5m ago") that keeps itself current. See `useCompactTimeAgo`. */
export function useTimeAgo(date: Date | null): string {
  return useRelativeTimeLabel(date, describeTimeAgo);
}

/**
 * A compact relative timestamp that keeps itself current.
 *
 * Call this from the smallest component that renders the text. The state lives there, so a tick
 * re-renders one `<Text>` and nothing above it — the row, the list, and the sidebar are never
 * involved.
 *
 * Two things keep the cost near zero:
 *
 * - **Ticking is not re-rendering.** A tick recomputes the label and only sets state if the
 *   string actually changed. A row reading "3d" is woken hourly and re-renders roughly once a
 *   day, when it becomes "4d".
 * - **The tier follows the label.** As a timestamp ages the label changes more slowly, so the
 *   subscription moves to a slower tier; past a week it unsubscribes for good, because a date
 *   never changes again.
 */
export function useCompactTimeAgo(date: Date | null): string {
  return useRelativeTimeLabel(date, describeCompactTimeAgo);
}

/** A relative label from a caller's `describe`, kept current. `describe` must be stable. */
export function useRelativeTimeLabel(
  date: Date | null,
  describe: (date: Date) => RelativeTimeLabel,
): string {
  // Keyed on the instant, not the Date object: the store parses a fresh Date on every payload, so
  // depending on identity would tear down and rebuild the subscription for an unchanged time.
  const time = date === null ? null : date.getTime();
  // Labels are worded in the app language, so a language change re-describes the same instant.
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const key = time === null ? null : `${time}|${language}`;
  // The label remembers which instant it describes. When a row is handed another time, as a
  // recycled list row is, the first render describes the new time instead of painting the old one.
  const [ticked, setTicked] = useState(() => ({ key, label: describeTime(time, describe) }));
  const label = ticked.key === key ? ticked.label : describeTime(time, describe);

  useEffect(() => {
    if (time === null) {
      setTicked(sameLabel(key, ""));
      return undefined;
    }

    const source = new Date(time);
    let current = describe(source);
    setTicked(sameLabel(key, current.label));

    let unsubscribe: (() => void) | null = null;

    const handleTick = () => {
      const next = describe(source);
      if (next.label !== current.label) {
        setTicked({ key, label: next.label });
      }
      if (next.resolution !== current.resolution) {
        // Aged into a slower tier — or out of them entirely.
        current = next;
        unsubscribe?.();
        unsubscribe = null;
        attach();
        return;
      }
      current = next;
    };

    const attach = () => {
      if (current.resolution === "static") return;
      unsubscribe = subscribeToRelativeTimeTick(current.resolution as TickResolution, handleTick);
    };

    attach();
    return () => {
      unsubscribe?.();
    };
  }, [time, key, describe]);

  return label;
}

function describeTime(time: number | null, describe: (date: Date) => RelativeTimeLabel): string {
  return time === null ? "" : describe(new Date(time)).label;
}

/** Keeps the state object when it already says this, so a mount does not re-render for nothing. */
function sameLabel(key: string | null, label: string) {
  return (previous: { key: string | null; label: string }) =>
    previous.key === key && previous.label === label ? previous : { key, label };
}
