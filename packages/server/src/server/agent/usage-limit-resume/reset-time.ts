const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A clock time this recently past is the reset that just happened, not tomorrow's. */
const JUST_PASSED_MS = 10 * MINUTE_MS;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const WALL_CLOCK =
  /^(?:([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:, (\d{4}))?(?:,| at)? )?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b/i;

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

function wallClockParts(time: number, timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(time);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read("year"),
    month: read("month") - 1,
    day: read("day"),
    asUtc: Date.UTC(
      read("year"),
      read("month") - 1,
      read("day"),
      read("hour"),
      read("minute"),
      read("second"),
    ),
  };
}

/** The instant at which clocks in `timeZone` show this time. */
function toInstant(day: CalendarDay, minutes: number, timeZone: string | undefined): number {
  const wall = Date.UTC(day.year, day.month, day.day) + minutes * MINUTE_MS;
  const offsetAt = (time: number) => wallClockParts(time, timeZone).asUtc - time;
  // The second reading corrects for an offset change between the guess and the answer.
  return wall - offsetAt(wall - offsetAt(wall));
}

/**
 * Reads the clock time a limit message opens with: "3:50am", "3pm", "Dec 12, 3pm",
 * "Dec 11th, 2026 3:56 PM". Without a date it is the next such time. Null when the text is not
 * a time or names an unknown zone. `timeZone` defaults to this machine's.
 */
export function readResetTime(
  text: string,
  options: { now: number; timeZone?: string },
): string | null {
  const match = WALL_CLOCK.exec(text);
  if (!match) return null;
  const [, monthName, dayText, yearText, hourText, minuteText = "0", meridiem] = match;
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const minutes = ((hour % 12) + (meridiem!.toLowerCase() === "pm" ? 12 : 0)) * 60 + minute;
  const { now, timeZone } = options;
  try {
    const today = wallClockParts(now, timeZone);
    const earliest = now - JUST_PASSED_MS;
    if (!monthName) {
      const time = toInstant(today, minutes, timeZone);
      return new Date(
        time >= earliest ? time : toInstant({ ...today, day: today.day + 1 }, minutes, timeZone),
      ).toISOString();
    }
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) return null;
    const day = { month, day: Number(dayText), year: yearText ? Number(yearText) : today.year };
    const time = toInstant(day, minutes, timeZone);
    // A date without a year that lies behind us belongs to next year.
    const passed = !yearText && time < now - DAY_MS;
    return new Date(
      passed ? toInstant({ ...day, year: day.year + 1 }, minutes, timeZone) : time,
    ).toISOString();
  } catch {
    // An unknown time zone name.
    return null;
  }
}
