import { useTranslation } from "react-i18next";
import type { ScheduleRun } from "@alp/protocol/schedule/types";
import { useFetchQuery } from "@/data/query";
import { useSessionStore } from "@/stores/session-store";

/** While a run is in flight the history polls so its status settles on screen. */
const RUNNING_POLL_MS = 5_000;

export function scheduleRunsQueryKey(serverId: string, scheduleId: string) {
  return ["schedule-runs", serverId, scheduleId] as const;
}

export interface UseScheduleRunsResult {
  runs: ScheduleRun[];
  isLoading: boolean;
  error: Error | null;
  refetch: () => void;
}

/**
 * A schedule's run history, newest first. The list query omits runs, so the
 * detail page reads them from `schedule/inspect` on the schedule's host.
 */
export function useScheduleRuns(input: {
  serverId: string;
  scheduleId: string;
}): UseScheduleRunsResult {
  const { t } = useTranslation();
  const { serverId, scheduleId } = input;
  const query = useFetchQuery({
    queryKey: scheduleRunsQueryKey(serverId, scheduleId),
    queryFn: async (): Promise<ScheduleRun[]> => {
      const client = useSessionStore.getState().sessions[serverId]?.client ?? null;
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const payload = await client.scheduleInspect({ id: scheduleId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      const runs = payload.schedule?.runs ?? [];
      return [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    },
    dataShape: "list",
    staleTimeMs: 2_000,
    refetchInterval: (current) =>
      current.state.data?.some((run) => run.status === "running") ? RUNNING_POLL_MS : false,
  });

  return {
    runs: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
    refetch: () => {
      void query.refetch();
    },
  };
}
