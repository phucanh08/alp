/** The default Bot's own directory per host, as remembered in the Bot profile. */
export type BotDirectoryByHost = Readonly<Record<string, string>>;

/** The directories of the other Bots per host, from the daemon's list and their live agents. */
export type BotDirectoriesByHost = Readonly<Record<string, readonly string[]>>;

/** The folder each host keeps its Bots in, as the host reports it; null when it did not say. */
export type BotsDirectoryByHost = Readonly<Record<string, string | null>>;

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

/**
 * True for a direct child of the folder the host keeps its Bots in. A Bot that was removed keeps
 * its directory and its workspace on the host, and a Bot just created has one before the list
 * knows it; neither may read as a project the user opened. The host names the folder: a folder
 * that is only called `alp-bots` is the user's own.
 */
function isInBotsParent(directory: string, botsDirectory: string | null | undefined): boolean {
  if (!botsDirectory) return false;
  const parent = normalizeDirectory(botsDirectory);
  const parts = normalizeDirectory(directory).split("/");
  return parts.length >= 3 && parts.slice(0, -1).join("/") === parent;
}

/** True when `directory` is one of `known` or sits directly inside the host's Bots folder. */
export function isBotOwnedDirectory(
  directory: string,
  known: readonly string[],
  botsDirectory: string | null = null,
): boolean {
  const normalized = normalizeDirectory(directory);
  return (
    isInBotsParent(normalized, botsDirectory) ||
    known.some((other) => normalizeDirectory(other) === normalized)
  );
}

function isBotDirectory(
  directoryByHost: BotDirectoryByHost,
  otherByHost: BotDirectoriesByHost,
  botsDirectories: BotsDirectoryByHost,
  serverId: string,
  directory: string | undefined,
): boolean {
  if (!directory) return false;
  const normalized = normalizeDirectory(directory);
  if (isInBotsParent(normalized, botsDirectories[serverId])) return true;
  const botDirectory = directoryByHost[serverId];
  if (botDirectory && normalizeDirectory(botDirectory) === normalized) return true;
  return (otherByHost[serverId] ?? []).some((other) => normalizeDirectory(other) === normalized);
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
  otherByHost: BotDirectoriesByHost = {},
  /** Where each host says it keeps its Bots; only a folder it names is the daemon's. */
  botsDirectories: BotsDirectoryByHost = {},
): P[] {
  const result: P[] = [];
  for (const project of projects) {
    const workspaces = project.workspaces.filter(
      (workspace) =>
        !isBotDirectory(
          directoryByHost,
          otherByHost,
          botsDirectories,
          workspace.serverId,
          workspace.workspaceDirectory,
        ) &&
        !isBotDirectory(
          directoryByHost,
          otherByHost,
          botsDirectories,
          workspace.serverId,
          workspace.projectRootPath,
        ),
    );
    if (workspaces.length === project.workspaces.length) {
      const emptyBotProject =
        workspaces.length === 0 &&
        project.hosts.some((host) =>
          isBotDirectory(
            directoryByHost,
            otherByHost,
            botsDirectories,
            host.serverId,
            project.iconWorkingDir,
          ),
        );
      if (!emptyBotProject) result.push(project);
    } else if (workspaces.length > 0) {
      result.push({ ...project, workspaces });
    }
  }
  return result;
}

/**
 * The default Bot directory per host from what the host holds. A live Bot agent's working directory wins
 * over the path this profile remembered, so a device that never opened the Bot still hides it.
 */
export function resolveBotDirectoryByHost(
  remembered: BotDirectoryByHost,
  agentDirectoryByHost: BotDirectoryByHost,
): BotDirectoryByHost {
  return { ...remembered, ...agentDirectoryByHost };
}
