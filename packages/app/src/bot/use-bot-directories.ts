import { useCallback, useMemo } from "react";
import { useProjectRootPaths, useRecommendedProjectPaths } from "@/stores/session-store-hooks";
import {
  hideBotProjectHosts,
  isBotDirectoryOnHost,
  type BotDirectorySources,
} from "./bot-workspace-filter";
import { useBotDirectoryByHost } from "./use-bot-host-sync";
import { useBotsDirectoryByHost, useOtherBotDirectoriesByHost } from "./use-bot-list";

/**
 * Where Bots live on every host, from the same three facts the sidebar hides them by. Lists that
 * show projects the user opened read this so a Bot's directory never passes for one of them.
 */
export function useBotDirectorySources(): BotDirectorySources {
  const directoryByHost = useBotDirectoryByHost();
  const otherByHost = useOtherBotDirectoriesByHost();
  const botsDirectories = useBotsDirectoryByHost();
  return useMemo(
    () => ({ directoryByHost, otherByHost, botsDirectories }),
    [botsDirectories, directoryByHost, otherByHost],
  );
}

/** `isBotDirectoryOnHost` bound to what the app knows now. */
export function useIsBotDirectory(): (
  serverId: string,
  directory: string | null | undefined,
) => boolean {
  const sources = useBotDirectorySources();
  return useCallback(
    (serverId, directory) => isBotDirectoryOnHost(sources, serverId, directory),
    [sources],
  );
}

function useWithoutBotDirectories(serverId: string | null, paths: string[]): string[] {
  const isBotDirectory = useIsBotDirectory();
  return useMemo(() => {
    if (!serverId) return paths;
    const kept = paths.filter((path) => !isBotDirectory(serverId, path));
    return kept.length === paths.length ? paths : kept;
  }, [isBotDirectory, paths, serverId]);
}

/** The host's project roots without any Bot's directory. */
export function useUserProjectRootPaths(serverId: string | null): string[] {
  return useWithoutBotDirectories(serverId, useProjectRootPaths(serverId));
}

/** The paths the Add project flow recommends, without any Bot's directory. */
export function useUserRecommendedProjectPaths(serverId: string | null): string[] {
  return useWithoutBotDirectories(serverId, useRecommendedProjectPaths(serverId));
}

/** The project root of a `useProjects` host entry. */
export const summaryHostRoot = (host: { repoRoot: string }): string => host.repoRoot;

/** The project root of a workspace structure host placement (`useHostProjects`). */
export const placementHostRoot = (host: { iconWorkingDir: string }): string => host.iconWorkingDir;

/**
 * A project list without each host's Bot project, by the sidebar's rule. Pass `summaryHostRoot` or
 * `placementHostRoot` (stable references) as `rootOf`.
 */
export function useWithoutBotProjectHosts<P extends { hosts: { serverId: string }[] }>(
  projects: P[],
  rootOf: (host: P["hosts"][number]) => string,
): P[] {
  const sources = useBotDirectorySources();
  return useMemo(() => {
    const kept = hideBotProjectHosts(projects, sources, rootOf);
    return kept.length === projects.length && kept.every((p, i) => p === projects[i])
      ? projects
      : kept;
  }, [projects, rootOf, sources]);
}
