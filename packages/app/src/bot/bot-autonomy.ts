import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";
import type { WorkspaceDescriptor } from "@/stores/session-store";

export type AutonomyExpiryId = "day" | "week" | "never";

export interface AutonomyExpiryOption {
  id: AutonomyExpiryId;
  /** Milliseconds from the moment the user confirms; null means until revoked. */
  ms: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The default is the first option: a grant that lapses on its own unless the user chose otherwise. */
export const AUTONOMY_EXPIRY_OPTIONS: readonly AutonomyExpiryOption[] = [
  { id: "week", ms: 7 * DAY_MS },
  { id: "day", ms: DAY_MS },
  { id: "never", ms: null },
];

export interface AutonomyProjectChoice {
  key: string;
  serverId: string;
  hostLabel: string;
  /** The project's root directory on that host, exactly as the host reports it. */
  directory: string;
  name: string;
}

interface SessionWithWorkspaces {
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
}

/**
 * The git projects the user can grant, one per host and root directory, from the workspaces the
 * session store already holds. Derive it in `useMemo` from the store's own `sessions` record.
 */
export function selectAutonomyProjects(input: {
  sessions: Readonly<Record<string, SessionWithWorkspaces | undefined>>;
  hostLabels: ReadonlyMap<string, string>;
}): AutonomyProjectChoice[] {
  const choices = new Map<string, AutonomyProjectChoice>();
  for (const [serverId, session] of Object.entries(input.sessions)) {
    if (!session) continue;
    for (const workspace of session.workspaces.values()) {
      if (
        workspace.projectKind !== "git" ||
        workspace.background ||
        !workspace.projectRootPath ||
        !workspace.projectDisplayName
      )
        continue;
      const key = `${serverId}:${workspace.projectRootPath}`;
      if (choices.has(key)) continue;
      choices.set(key, {
        key,
        serverId,
        hostLabel: input.hostLabels.get(serverId) ?? serverId,
        directory: workspace.projectRootPath,
        name: workspace.projectDisplayName,
      });
    }
  }
  return [...choices.values()].sort(
    (a, b) => a.hostLabel.localeCompare(b.hostLabel) || a.name.localeCompare(b.name),
  );
}

export interface AutonomyGrantRow {
  id: string;
  directory: string;
  name: string;
  hostLabel: string;
  createdAt: string;
  expiresAt: string | null;
}

function lastSegment(directory: string): string {
  const parts = directory.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? directory;
}

export function selectAutonomyGrantRows(input: {
  grants: readonly BotAutonomyGrant[];
  hostLabels: ReadonlyMap<string, string>;
}): AutonomyGrantRow[] {
  return input.grants.map((grant) => ({
    id: grant.id,
    directory: grant.directory,
    name: lastSegment(grant.directory),
    hostLabel: input.hostLabels.get(grant.serverId) ?? grant.serverId,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
  }));
}
