import type { AgentUsageLimit } from "../../agent-sdk-types.js";
import { readResetTime } from "../../usage-limit-resume/reset-time.js";
import { readCodexRateLimitUsage } from "./rate-limit-usage.js";

const LIMIT_TEXT = /^You['’]ve hit your usage limit\b/;
const RESET_TEXT = /\btry again at (.+)$/i;

/** The latest reset among the account's used-up windows: work can go on once all have reset. */
function exhaustedWindowReset(rateLimits: unknown, now: number): string | null {
  const resets = (readCodexRateLimitUsage(rateLimits)?.windows ?? [])
    .filter((window) => (window.usedPct ?? 0) >= 100)
    .flatMap((window) => (window.resetsAt ? [Date.parse(window.resetsAt)] : []))
    .filter((time) => time > now);
  return resets.length ? new Date(Math.max(...resets)).toISOString() : null;
}

/**
 * The usage limit that failed a turn, or null when something else did.
 *
 * Codex reports `usageLimitExceeded` for an exhausted plan window and also for an exceeded API
 * quota, depleted workspace credits, a spend cap and a plan without Codex. Only the first lifts by
 * itself, so a limit needs a used-up window with a reset, or Codex's plan limit sentence.
 */
export function readCodexUsageLimit(input: {
  /** `turn.error.codexErrorInfo`. Absent from older app servers. */
  errorInfo: unknown;
  errorText: string;
  /** The latest `account/rateLimits/updated` snapshot. */
  rateLimits: unknown;
  now?: number;
}): AgentUsageLimit | null {
  const { errorInfo, errorText, now = Date.now() } = input;
  if (errorInfo != null && errorInfo !== "usageLimitExceeded") return null;
  const isPlanLimit = LIMIT_TEXT.test(errorText);
  const windowReset =
    errorInfo === "usageLimitExceeded" || isPlanLimit
      ? exhaustedWindowReset(input.rateLimits, now)
      : null;
  if (windowReset) return { resetsAt: windowReset };
  if (!isPlanLimit) return null;
  // Codex formats the time on this machine, in its local zone.
  const reset = RESET_TEXT.exec(errorText);
  return { resetsAt: reset ? readResetTime(reset[1]!, { now }) : null };
}
