import type { WorkspaceDescriptor } from "@/stores/session-store";
import { isBotOwnedDirectory } from "./bot-workspace-filter";

export interface BotProjectChoice {
  /** The project's root directory on the Bot host, as the host reports it. */
  path: string;
  name: string;
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * The projects the user can give a Bot, from the workspaces the session store holds for the Bot
 * host: one per root directory, never a Bot's own directory. A project the Bot already looks
 * after that the host no longer lists is kept, named by its folder, so saving the form cannot
 * drop it without the user asking. Derive it in `useMemo`, never inside a store selector.
 */
export function selectBotProjectChoices(input: {
  workspaces: Iterable<WorkspaceDescriptor>;
  /** Every Bot's directory the app knows on that host. */
  botDirectories: readonly string[];
  /** The folder the host keeps its Bots in, from the host; null when unknown. */
  botsDirectory?: string | null;
  /** The paths the form currently has selected. */
  selected: readonly string[];
}): BotProjectChoice[] {
  const choices = new Map<string, BotProjectChoice>();
  for (const workspace of input.workspaces) {
    const path = workspace.projectRootPath;
    if (!path || workspace.background || !workspace.projectDisplayName) continue;
    if (
      choices.has(path) ||
      isBotOwnedDirectory(path, input.botDirectories, input.botsDirectory ?? null)
    )
      continue;
    choices.set(path, { path, name: workspace.projectDisplayName });
  }
  const sorted = [...choices.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const path of input.selected) {
    if (!choices.has(path)) sorted.push({ path, name: lastSegment(path) });
  }
  return sorted;
}
