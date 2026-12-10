import { describe, expect, it } from "vitest";
import { readCodexUsageLimit } from "./usage-limit.js";

// Recorded from Codex sessions, October to December 2026.
const DATED =
  "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 11th, 2026 3:56 PM.";
const SAME_DAY =
  "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 1:02 PM.";
const limit = "usageLimitExceeded";
/** The instant this machine's clock shows the time, which is how Codex formats it. */
const local = (...parts: [number, number, number, number, number]) => new Date(...parts);

describe("readCodexUsageLimit", () => {
  const now = local(2026, 11, 10, 9, 0).getTime();

  it("takes the reset from the used-up window", () => {
    const resetsAt = Math.floor(now / 1000) + 7200;
    expect(
      readCodexUsageLimit({
        errorInfo: limit,
        errorText: DATED,
        rateLimits: {
          limitId: "codex",
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: resetsAt + 90_000 },
        },
        now,
      }),
    ).toEqual({ resetsAt: new Date(resetsAt * 1000).toISOString() });
  });

  it("waits for the last of several used-up windows", () => {
    const resetsAt = Math.floor(now / 1000) + 7200;
    expect(
      readCodexUsageLimit({
        errorInfo: limit,
        errorText: DATED,
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
          secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: resetsAt + 90_000 },
        },
        now,
      }),
    ).toEqual({ resetsAt: new Date((resetsAt + 90_000) * 1000).toISOString() });
  });

  it.each([limit, undefined])(
    "reads the message without a snapshot (errorInfo %s)",
    (errorInfo) => {
      expect(
        readCodexUsageLimit({ errorInfo, errorText: DATED, rateLimits: undefined, now }),
      ).toEqual({ resetsAt: local(2026, 11, 11, 15, 56).toISOString() });
      expect(
        readCodexUsageLimit({ errorInfo, errorText: SAME_DAY, rateLimits: undefined, now }),
      ).toEqual({ resetsAt: local(2026, 11, 10, 13, 2).toISOString() });
    },
  );

  it("reports a certain limit with an unknown reset", () => {
    expect(
      readCodexUsageLimit({
        errorInfo: limit,
        errorText: "You’ve hit your usage limit. Try again later.",
        rateLimits: { primary: { usedPercent: 12, resetsAt: Math.floor(now / 1000) + 60 } },
        now,
      }),
    ).toEqual({ resetsAt: null });
  });

  // Codex sends `usageLimitExceeded` for these too.
  it.each([
    "Quota exceeded. Check your plan and billing details.",
    "Your workspace is out of credits. Add credits to continue.",
    "You hit your spend cap set in your workspace. Increase your spend cap to continue.",
    "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
  ])("does not wait for money: %s", (errorText) => {
    expect(readCodexUsageLimit({ errorInfo: limit, errorText, rateLimits: null, now })).toBeNull();
  });

  it.each([
    ["serverOverloaded", "Selected model is at capacity. Please try a different model."],
    ["rateLimitExceeded", "Rate limit reached. Please try again in 2s."],
    ["unauthorized", "Your access token could not be refreshed."],
    ["apiKeySpendLimitExceeded", "Spend limit exceeded"],
    [{ responseTooManyFailedAttempts: { httpStatusCode: 429 } }, "exceeded retry limit"],
    [undefined, "stream disconnected before completion"],
  ])("does not treat %j as a limit", (errorInfo, errorText) => {
    const rateLimits = {
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 60 },
    };
    expect(readCodexUsageLimit({ errorInfo, errorText, rateLimits, now })).toBeNull();
  });
});
