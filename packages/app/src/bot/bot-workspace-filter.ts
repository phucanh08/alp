/** The default Bot's own directory per host, as remembered in the Bot profile. */
export type BotDirectoryByHost = Readonly<Record<string, string>>;

/** The directories of the other Bots per host, from the daemon's list and their live agents. */
export type BotDirectoriesByHost = Readonly<Record<string, readonly string[]>>;

/** The folder the daemon makes every other Bot's directory in (`~/alp-bots/<id>`). */
const BOTS_PARENT_DIRECTORY_NAME = "alp-bots";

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
 * True for a direct child of a folder named `alp-bots`. A Bot that was removed keeps its
 * directory and its workspace on the host, and a Bot just created has one before the list
 * knows it; neither may read as a project the user opened.
 */
function isInBotsParent(directory: string): boolean {
  const parts = normalizeDirectory(directory).split("/");
  return parts.length >= 3 && parts[parts.length - 2] === BOTS_PARENT_DIRECTORY_NAME;
}

/** True when `directory` is one of `known` or sits directly inside `alp-bots`. */
export function isBotOwnedDirectory(directory: string, known: readonly string[]): boolean {
  const normalized = normalizeDirectory(directory);
  return (
    isInBotsParent(normalized) || known.some((other) => normalizeDirectory(other) === normalized)
  );
}

function isBotDirectory(
  directoryByHost: BotDirectoryByHost,
  otherByHost: BotDirectoriesByHost,
  botsHosts: ReadonlySet<string>,
  serverId: string,
  directory: string | undefined,
): boolean {
  if (!directory) return false;
  const normalized = normalizeDirectory(directory);
  // Only a host that keeps several Bots makes directories in `alp-bots`.
  if (botsHosts.has(serverId) && isInBotsParent(normalized)) return true;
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
  /** Hosts that report `bots`: only there is a folder named `alp-bots` the daemon's. */
  botsHosts: ReadonlySet<string> = new Set(),
): P[] {
  const result: P[] = [];
  for (const project of projects) {
    const workspaces = project.workspaces.filter(
      (workspace) =>
        !isBotDirectory(
          directoryByHost,
          otherByHost,
          botsHosts,
          workspace.serverId,
          workspace.workspaceDirectory,
        ) &&
        !isBotDirectory(
          directoryByHost,
          otherByHost,
          botsHosts,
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
            botsHosts,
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
