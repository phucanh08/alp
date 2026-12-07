/** The Bot's own directory per host, as remembered in the Bot profile. */
export type BotDirectoryByHost = Readonly<Record<string, string>>;

function normalizeDirectory(directory: string): string {
  const trimmed = directory.length > 1 ? directory.replace(/[\\/]+$/u, "") : directory;
  return trimmed.replaceAll("\\", "/");
}

interface BotFilterWorkspace {
  serverId: string;
  projectRootPath?: string;
  workspaceDirectory?: string;
}

interface BotFilterProject<W extends BotFilterWorkspace> {
  iconWorkingDir: string;
  hosts: readonly { serverId: string }[];
  workspaces: readonly W[];
}

function isBotDirectory(
  directoryByHost: BotDirectoryByHost,
  serverId: string,
  directory: string | undefined,
): boolean {
  const botDirectory = directoryByHost[serverId];
  if (!botDirectory || !directory) return false;
  return normalizeDirectory(botDirectory) === normalizeDirectory(directory);
}

/**
 * Drops the Bot's own project and workspace from the sidebar list. The Bot is reachable only
 * through its row, so the directory it works in (created by `startBotAgent`, remembered per host)
 * must not read as a project the user opened; its agent lives inside that workspace and goes with
 * it. Matching is by the remembered path, so a user's project that merely shares the name stays.
 */
export function hideBotWorkspaces<W extends BotFilterWorkspace, P extends BotFilterProject<W>>(
  projects: readonly P[],
  directoryByHost: BotDirectoryByHost,
): P[] {
  if (Object.keys(directoryByHost).length === 0) return [...projects];
  const result: P[] = [];
  for (const project of projects) {
    const workspaces = project.workspaces.filter(
      (workspace) =>
        !isBotDirectory(directoryByHost, workspace.serverId, workspace.workspaceDirectory) &&
        !isBotDirectory(directoryByHost, workspace.serverId, workspace.projectRootPath),
    );
    if (workspaces.length === project.workspaces.length) {
      const emptyBotProject =
        workspaces.length === 0 &&
        project.hosts.some((host) =>
          isBotDirectory(directoryByHost, host.serverId, project.iconWorkingDir),
        );
      if (!emptyBotProject) result.push(project);
    } else if (workspaces.length > 0) {
      result.push({ ...project, workspaces });
    }
  }
  return result;
}

/**
 * The Bot directory per host from what the host holds. A live Bot agent's working directory wins
 * over the path this profile remembered, so a device that never opened the Bot still hides it.
 */
export function resolveBotDirectoryByHost(
  remembered: BotDirectoryByHost,
  agentDirectoryByHost: BotDirectoryByHost,
): BotDirectoryByHost {
  return { ...remembered, ...agentDirectoryByHost };
}
