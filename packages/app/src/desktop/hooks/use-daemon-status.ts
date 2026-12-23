import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getDesktopDaemonLogs,
  getDesktopDaemonStatus,
  shouldUseDesktopDaemon,
  type DesktopDaemonLogs,
  type DesktopDaemonStatus,
} from "@/desktop/daemon/desktop-daemon";
import { useDesktopIpcQueryErrorToast } from "@/desktop/hooks/desktop-ipc-error";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";

const DAEMON_STATUS_QUERY_KEY = ["desktopDaemonStatus"] as const;

interface DaemonStatusData {
  status: DesktopDaemonStatus;
  logs: DesktopDaemonLogs;
}

async function loadDaemonStatus(): Promise<DaemonStatusData> {
  const [status, logs] = await Promise.all([getDesktopDaemonStatus(), getDesktopDaemonLogs()]);
  return { status, logs };
}

export function useDaemonStatus() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const enabled = shouldUseDesktopDaemon();

  const query = useQuery<DaemonStatusData, Error>({
    queryKey: DAEMON_STATUS_QUERY_KEY,
    enabled,
    staleTime: 30_000,
    refetchOnMount: "always",
    retry: false,
    queryFn: loadDaemonStatus,
  });
  useDesktopIpcQueryErrorToast({
    error: query.error,
    message: t("desktop.daemon.loadFailed"),
    logLabel: "[DesktopDaemon] Failed to load daemon status",
  });

  const setStatus = useCallback(
    (status: DesktopDaemonStatus) => {
      queryClient.setQueryData<DaemonStatusData>(DAEMON_STATUS_QUERY_KEY, (prev) =>
        prev ? { ...prev, status } : undefined,
      );
    },
    [queryClient],
  );

  const refetch = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: DAEMON_STATUS_QUERY_KEY });
  }, [queryClient]);

  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error instanceof Error ? query.error.message : null,
    setStatus,
    refetch,
  };
}

/**
 * The built-in daemon this app runs on `serverId` is stopped, as the desktop reports it. Its
 * connection then fails because nothing is listening, which is the expected state rather than an
 * error. Reads the same query as the Daemon page, without its failure toast.
 */
export function useIsBuiltInDaemonStopped(serverId: string): boolean {
  const localServerId = useLocalDaemonServerId();
  const isBuiltIn = localServerId !== null && localServerId === serverId;
  const query = useQuery<DaemonStatusData, Error>({
    queryKey: DAEMON_STATUS_QUERY_KEY,
    enabled: shouldUseDesktopDaemon() && isBuiltIn,
    staleTime: 30_000,
    retry: false,
    queryFn: loadDaemonStatus,
  });
  return isBuiltIn && query.data?.status.status === "stopped";
}
