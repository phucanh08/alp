import { describe, expect, it } from "vitest";
import { readResetTime } from "./reset-time.js";

const at = (iso: string) => Date.parse(iso);

describe("readResetTime", () => {
  // Saigon is UTC+7 all year.
  it.each([
    ["3:50am", "2026-12-02T15:00:00Z", "2026-12-02T20:50:00.000Z"],
    ["3pm", "2026-11-26T01:00:00Z", "2026-11-26T08:00:00.000Z"],
    ["6pm", "2026-11-24T12:30:00Z", "2026-11-25T11:00:00.000Z"],
    ["12am", "2026-12-02T15:00:00Z", "2026-12-02T17:00:00.000Z"],
    ["12:30pm", "2026-12-02T01:00:00Z", "2026-12-02T05:30:00.000Z"],
    ["Dec 12, 3pm", "2026-12-10T01:00:00Z", "2026-12-12T08:00:00.000Z"],
    ["Dec 12 at 3pm", "2026-12-10T01:00:00Z", "2026-12-12T08:00:00.000Z"],
    ["Jan 2, 9am", "2026-12-30T01:00:00Z", "2027-01-02T02:00:00.000Z"],
  ])("reads %s seen at %s", (text, now, expected) => {
    expect(readResetTime(text, { now: at(now), timeZone: "Asia/Saigon" })).toBe(expected);
  });

  it("keeps a time that passed minutes ago instead of moving it to tomorrow", () => {
    expect(readResetTime("3pm", { now: at("2026-12-02T08:00:20Z"), timeZone: "Asia/Saigon" })).toBe(
      "2026-12-02T08:00:00.000Z",
    );
  });

  it("uses the zone's own offset on the day of the reset", () => {
    // New York leaves daylight time at 2am on 2026-11-01.
    expect(
      readResetTime("Nov 1, 9am", {
        now: at("2026-10-30T12:00:00Z"),
        timeZone: "America/New_York",
      }),
    ).toBe("2026-11-01T14:00:00.000Z");
  });

  it("gives up on text it does not know", () => {
    const now = at("2026-12-02T08:00:00Z");
    expect(readResetTime("soon", { now })).toBeNull();
    expect(readResetTime("25pm", { now })).toBeNull();
    expect(readResetTime("3pm", { now, timeZone: "Mars/Olympus" })).toBeNull();
  });
});
