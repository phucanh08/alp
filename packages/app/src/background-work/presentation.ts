import type { AgentBackgroundWorkSummary } from "@alp/protocol/messages";
import { countedBackgroundWork } from "@alp/protocol/agent-state-bucket";

/** Heartbeats have their own pill: the agent is not doing them between runs. */
export function listedBackgroundWork<T extends { kind: string }>(items: readonly T[]): T[] {
  return items.filter((item) => item.kind !== "heartbeat");
}

/**
 * What the pill counts. The agent's summary cannot tell a heartbeat from a PR watch, so only the
 * list can leave heartbeats out. Until it arrives, count running work, which never includes one.
 * If it fails, count everything so the pill and its Retry stay reachable.
 */
export function backgroundWorkCount({
  listed,
  status,
  summary,
}: {
  listed: readonly unknown[] | null;
  status: "loading" | "stale" | "ready" | "error";
  summary: AgentBackgroundWorkSummary | undefined;
}): number {
  if (listed) return listed.length;
  return status === "error" ? (summary?.count ?? 0) : countedBackgroundWork(summary);
}

export function backgroundWorkText(
  item: { description: string | null; command?: string },
  kind: string,
): { title: string; command: string | null } {
  const title = item.description ?? item.command ?? kind;
  return { title, command: item.command && item.command !== title ? item.command : null };
}

const USAGE_LIMIT_KIND = "usage-limit";

export function isUsageLimitWait(item: { kind: string }): boolean {
  return item.kind === USAGE_LIMIT_KIND;
}

/**
 * The pill separates a wait for the usage limit from work the agent started: the first names the
 * time it continues, the second a count.
 */
export function splitUsageLimitWait({
  listed,
  count,
  summary,
}: {
  listed: readonly { kind: string; resumesAt?: string }[] | null;
  count: number;
  summary: AgentBackgroundWorkSummary | undefined;
}): { resumesAt: string | null; otherCount: number } {
  const resumesAt = listed
    ? listed.find(isUsageLimitWait)?.resumesAt
    : summary?.usageLimitResumesAt;
  return resumesAt ? { resumesAt, otherCount: count - 1 } : { resumesAt: null, otherCount: count };
}
