import { describe, expect, it } from "vitest";
import { readClaudeUsageLimit } from "./usage-limit.js";

// Recorded from Claude Code transcripts, November and December 2026.
const FIVE_HOUR_TEXT = "You've hit your 5-hour limit · resets 3:50am (Asia/Saigon)";
const WEEKLY_TEXT = "You've hit your weekly limit · resets 3pm (Asia/Saigon)";
const recorded = (rateLimitType: string, resetsAt: number | undefined) => ({
  status: "rejected",
  resetsAt,
  unifiedRateLimitFallbackAvailable: false,
  rateLimitType,
  overageStatus: "rejected",
  overageDisabledReason: "org_level_disabled",
  upgradePaths: ["upgrade_plan", "overage"],
});
const NOW = Date.parse("2026-12-02T15:00:00Z");

describe("readClaudeUsageLimit", () => {
  it("takes the reset from the rejected account state", () => {
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: FIVE_HOUR_TEXT,
        rateLimitInfo: recorded("five_hour", 1796244600),
        now: NOW,
      }),
    ).toEqual({ resetsAt: "2026-12-02T20:50:00.000Z" });
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: WEEKLY_TEXT,
        rateLimitInfo: recorded("seven_day", 1795680000),
        now: Date.parse("2026-11-25T15:00:00Z"),
      }),
    ).toEqual({ resetsAt: "2026-11-26T08:00:00.000Z" });
  });

  it("reads the message when no account state arrived", () => {
    for (const errorKind of ["rate_limit", undefined])
      expect(
        readClaudeUsageLimit({
          errorKind,
          errorText: FIVE_HOUR_TEXT,
          rateLimitInfo: undefined,
          now: NOW,
        }),
      ).toEqual({ resetsAt: "2026-12-02T20:50:00.000Z" });
  });

  it("ignores a reset kept from a window that is already over", () => {
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: FIVE_HOUR_TEXT,
        rateLimitInfo: recorded("five_hour", NOW / 1000 - 3600),
        now: NOW,
      }),
    ).toEqual({ resetsAt: "2026-12-02T20:50:00.000Z" });
  });

  it("uses the matching window when the state names no reset", () => {
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: "You've hit your weekly limit",
        rateLimitInfo: {
          ...recorded("seven_day", undefined),
          unifiedWindows: {
            five_hour: { resetsAt: 1796244600 },
            seven_day: { resetsAt: 1796500000 },
          },
        },
        now: NOW,
      }),
    ).toEqual({ resetsAt: new Date(1796500000_000).toISOString() });
  });

  it("reports a certain limit with an unknown reset", () => {
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: "You've hit your weekly limit",
        rateLimitInfo: undefined,
        now: NOW,
      }),
    ).toEqual({ resetsAt: null });
  });

  it.each([
    ["overloaded", "API Error: 529 Overloaded"],
    ["server_error", "API Error: 500 Internal server error"],
    ["authentication_failed", "Invalid API key · Please run /login"],
    ["billing_error", "Credit balance is too low"],
    ["account_on_hold", "Your account is on hold"],
  ])("does not treat %s as a limit, even after one was rejected", (errorKind, errorText) => {
    expect(
      readClaudeUsageLimit({
        errorKind,
        errorText,
        rateLimitInfo: recorded("five_hour", 1796244600),
        now: NOW,
      }),
    ).toBeNull();
  });

  it("does not treat a short API rate limit as a usage limit", () => {
    for (const rateLimitInfo of [
      undefined,
      { status: "allowed", rateLimitType: "five_hour", resetsAt: 1796244600 },
      { status: "allowed_warning", rateLimitType: "five_hour", resetsAt: 1796244600 },
    ])
      expect(
        readClaudeUsageLimit({
          errorKind: "rate_limit",
          errorText: "API Error: Request rejected (429) · this may be a temporary capacity issue",
          rateLimitInfo,
          now: NOW,
        }),
      ).toBeNull();
  });

  it("does not wait for money", () => {
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: "You've hit your monthly spend limit",
        rateLimitInfo: recorded("overage", undefined),
        now: NOW,
      }),
    ).toBeNull();
    expect(
      readClaudeUsageLimit({
        errorKind: "rate_limit",
        errorText: "Opus requires usage credits.",
        rateLimitInfo: { ...recorded("five_hour", 1796244600), errorCode: "credits_required" },
        now: NOW,
      }),
    ).toBeNull();
  });
});
