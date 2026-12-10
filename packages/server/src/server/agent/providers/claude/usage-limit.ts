import { z } from "zod";
import type { AgentUsageLimit } from "../../agent-sdk-types.js";
import { readResetTime } from "../../usage-limit-resume/reset-time.js";

const RateLimitInfoSchema = z.object({
  status: z.string(),
  resetsAt: z.number().finite().optional(),
  rateLimitType: z.string().optional(),
  errorCode: z.string().optional(),
  unifiedWindows: z.record(z.string(), z.unknown()).optional(),
});
const WindowSchema = z.object({ resetsAt: z.number().finite() });

/** "You've hit your 5-hour limit · resets 3:50am (Asia/Saigon)". */
const LIMIT_TEXT = /^You['’]ve hit your (.+?) limit\b/;
const RESET_TEXT = /\bresets (.+?) \(([^()]+)\)/;
/** Limits on money. Without a named reset, only a person lifts them. */
const BILLING_LIMIT = /\b(spend|spending|credits?|budget|monthly)\b/i;

type RateLimitInfo = z.infer<typeof RateLimitInfoSchema>;

function resetFromEpoch(seconds: number | undefined, now: number): string | null {
  // Claude Code repeats the account state only when it changes, so one kept from an earlier turn
  // may describe a window that has reset since.
  return seconds !== undefined && seconds * 1000 > now
    ? new Date(seconds * 1000).toISOString()
    : null;
}

function readRejectedState(rateLimitInfo: unknown): RateLimitInfo | null {
  const parsed = RateLimitInfoSchema.safeParse(rateLimitInfo);
  return parsed.success && parsed.data.status === "rejected" ? parsed.data : null;
}

/** The reset of the rejected limit, or of the window it names. */
function readStateReset(state: RateLimitInfo | null, now: number): string | null {
  if (!state) return null;
  const window = WindowSchema.safeParse(state.unifiedWindows?.[state.rateLimitType ?? ""]);
  return (
    resetFromEpoch(state.resetsAt, now) ??
    resetFromEpoch(window.success ? window.data.resetsAt : undefined, now)
  );
}

/**
 * The usage limit that failed a turn, or null when something else did.
 *
 * `rate_limit` alone also covers a short API 429 that Claude Code gave up on. The account's own
 * state (`rate_limit_info.status: "rejected"`) or the limit sentence tells the two apart.
 */
export function readClaudeUsageLimit(input: {
  /** `error` of the turn's last API error reply. Absent from older CLIs. */
  errorKind: string | undefined;
  errorText: string;
  /** The latest `rate_limit_info` of this process. */
  rateLimitInfo: unknown;
  now?: number;
}): AgentUsageLimit | null {
  const { errorKind, errorText, now = Date.now() } = input;
  if (errorKind !== undefined && errorKind !== "rate_limit") return null;
  const state = readRejectedState(input.rateLimitInfo);
  if (state?.errorCode === "credits_required") return null;

  // Without an error kind the kept state cannot be tied to this failure.
  const stateReset = errorKind ? readStateReset(state, now) : null;
  if (stateReset) return { resetsAt: stateReset };

  const limitName = LIMIT_TEXT.exec(errorText)?.[1];
  if (!limitName) return null;
  const reset = RESET_TEXT.exec(errorText);
  const textReset = reset ? readResetTime(reset[1]!, { now, timeZone: reset[2] }) : null;
  if (textReset) return { resetsAt: textReset };
  const needsMoney = BILLING_LIMIT.test(limitName) || state?.rateLimitType === "overage";
  return needsMoney ? null : { resetsAt: null };
}
