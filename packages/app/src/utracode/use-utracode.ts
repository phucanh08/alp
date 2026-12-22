import { i18n } from "@/i18n/i18next";
import { useCallback, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { JsonValue } from "@alp/protocol/agent-types";
import type { UtracodeLibraryChange } from "@alp/protocol/messages";
import { agentCommandsQueryRoot } from "@/agent-commands/cache";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export const UTRACODE_PROVIDERS = ["claude", "codex"] as const;

function requireClient<T>(client: T | null): T {
  if (!client) throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
  return client;
}

function unwrap<T extends { error: string | null }>(payload: T): T {
  if (payload.error) throw new Error(payload.error);
  return payload;
}

export function useUtracodeAvailability(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "utracode");
  return { client, connected, supported, ready: supported && connected && client !== null };
}

/** `cwd` picks the repo layer that overlays the host and bundled entries. */
export function useUtracodeLibrary(serverId: string, cwd: string | null) {
  const { client, ready } = useUtracodeAvailability(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["host", serverId, "utracode-library", cwd] as const,
    [serverId, cwd],
  );
  const snapshot = useFetchQuery({
    queryKey,
    queryFn: async () => unwrap(await requireClient(client).getUtracodeLibrarySnapshot(cwd ?? "")),
    enabled: ready && cwd !== null,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
  });
  const apply = useMutation({
    mutationFn: async (change: UtracodeLibraryChange) =>
      unwrap(await requireClient(client).applyUtracodeLibraryChange(change)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["host", serverId, "utracode-library"] });
      // The host default decides which slash commands every composer offers.
      return queryClient.invalidateQueries({ queryKey: agentCommandsQueryRoot(serverId) });
    },
  });
  const loadEntry = useCallback(
    async (kind: "agent" | "guide" | "script", id: string) =>
      unwrap(await requireClient(client).getUtracodeLibraryEntry(cwd ?? "", kind, id)),
    [client, cwd],
  );
  return { snapshot, apply, loadEntry };
}

export function useUtracodeRuns(serverId: string, workspaceId: string | null) {
  const { client, ready } = useUtracodeAvailability(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["host", serverId, "utracode-runs", workspaceId] as const,
    [serverId, workspaceId],
  );
  const runs = useFetchQuery({
    queryKey,
    queryFn: async () =>
      unwrap(await requireClient(client).listUtracodeRuns(workspaceId ?? "")).runs,
    enabled: ready && workspaceId !== null,
    retry: false,
    dataShape: "value",
    staleTimeMs: 0,
    // A running workflow changes under the panel; the run store is the source of truth.
    refetchInterval: 4000,
  });
  const resume = useMutation({
    mutationFn: async (input: { runId: string; decisions?: unknown }) =>
      unwrap(
        await requireClient(client).resumeUtracodeRun(
          workspaceId ?? "",
          input.runId,
          input.decisions,
        ),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  return { runs, resume };
}

export type WorkspaceChoice = "inherit" | "on" | "off";

/** The workspace's own flag, or `inherit` when it carries none and follows the host default. */
export function workspaceChoice(metadata: Record<string, unknown> | undefined): WorkspaceChoice {
  const value = metadata?.utracode;
  if (value === true) return "on";
  if (value === false) return "off";
  return "inherit";
}

/** `inherit` removes the flag; `on` and `off` are explicit and survive a change of host default. */
export function workspaceChoicePatch(choice: WorkspaceChoice): Record<string, JsonValue> {
  return { utracode: choice === "inherit" ? null : choice === "on" };
}

/** Opt-in is workspace metadata; the slash command lists depend on it, so refresh them on change. */
export function useUtracodeWorkspaceChoice(serverId: string) {
  const { client } = useUtracodeAvailability(serverId);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { workspaceId: string; choice: WorkspaceChoice }) =>
      requireClient(client).setWorkspaceMetadata(
        input.workspaceId,
        workspaceChoicePatch(input.choice),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: agentCommandsQueryRoot(serverId) }),
  });
}
