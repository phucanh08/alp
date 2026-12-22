import type { ActionDeclined, ActionHandler } from "@/actions";
import { COMMAND_CENTER_FILES_SUBLIST_ID } from "@/command-center/sublist";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import {
  buildNewWorkspaceRoute,
  buildSettingsRoute,
  parseHostWorkspaceRouteFromPathname,
} from "@/utils/host-routes";
import {
  getRelativeSidebarShortcutTarget,
  type SidebarShortcutWorkspaceTarget,
} from "@/utils/sidebar-shortcuts";

const DECLINED: ActionDeclined = { handled: false };

/** The core actions the app shell runs. Every other core action runs only in a mounted surface. */
export const APP_SHELL_ACTION_IDS = [
  "alp/project.open",
  "alp/settings.toggle",
  "alp/command-center.toggle",
  "alp/command-center.files",
  "alp/command-center.archived",
  "alp/shortcuts-dialog.toggle",
  "alp/theme.cycle",
  "alp/sidebar.toggle.left",
  "alp/sidebar.toggle.both",
  "alp/workspace.navigate.index",
  "alp/workspace.previous",
  "alp/workspace.next",
  "alp/workspace.switcher.next",
  "alp/workspace.switcher.previous",
] as const;

export type AppShellActionId = (typeof APP_SHELL_ACTION_IDS)[number];

/** The app shell's `run` for each action it owns. */
export type AppShellRuns = Readonly<Record<AppShellActionId, ActionHandler>>;

/** What the app shell's actions act on: the route, navigation, and the shell's own toggles. */
export interface AppShell {
  pathname(): string;
  isMobile(): boolean;
  router: {
    push(route: string): void;
    replace(route: string): void;
    back(): void;
  };
  /** The workspace navigation last selected, which can be ahead of the route. */
  selectedWorkspace(): SidebarShortcutWorkspaceTarget | null;
  navigateToWorkspace(target: SidebarShortcutWorkspaceTarget): void;
  /** Returns whether there was a workspace to go back to. */
  navigateToLastWorkspace(): boolean;
  /** Returns whether the switcher took the step. */
  cycleWorkspaceSwitcher(delta: 1 | -1): boolean;
  openProjectPicker(): void;
  toggleAgentList(): void;
  cycleTheme(): void;
  dispatch(actionId: string): boolean;
}

/**
 * The app shell's `run` for the core actions no screen owns: navigation,
 * global toggles, and the fallbacks a focused workspace declines.
 */
export function createAppShellRuns(shell: AppShell): AppShellRuns {
  function sidebarTargets(): readonly SidebarShortcutWorkspaceTarget[] {
    return useKeyboardShortcutsStore.getState().sidebarShortcutWorkspaceTargets;
  }

  function jumpTo(target: SidebarShortcutWorkspaceTarget | null): void | ActionDeclined {
    if (!target) return DECLINED;
    shell.navigateToWorkspace({ serverId: target.serverId, workspaceId: target.workspaceId });
  }

  function jumpRelative(delta: 1 | -1): void | ActionDeclined {
    const targets = sidebarTargets();
    if (targets.length === 0) return DECLINED;
    const current =
      shell.selectedWorkspace() ?? parseHostWorkspaceRouteFromPathname(shell.pathname());
    return jumpTo(
      getRelativeSidebarShortcutTarget({
        targets,
        currentTarget: current
          ? { serverId: current.serverId, workspaceId: current.workspaceId }
          : null,
        delta,
      }),
    );
  }

  function cycleSwitcher(delta: 1 | -1): void | ActionDeclined {
    return shell.cycleWorkspaceSwitcher(delta) ? undefined : DECLINED;
  }

  return {
    "alp/project.open": () => shell.openProjectPicker(),
    "alp/settings.toggle": () => {
      if (!shell.pathname().startsWith("/settings")) {
        shell.router.push(buildSettingsRoute());
      } else if (!shell.isMobile()) {
        returnFromSettings(shell);
      } else {
        shell.router.back();
      }
    },
    "alp/command-center.toggle": () => {
      const store = useKeyboardShortcutsStore.getState();
      store.setCommandCenterOpen(!store.commandCenterOpen);
    },
    "alp/command-center.files": () => {
      if (!parseHostWorkspaceRouteFromPathname(shell.pathname())) {
        return shell.dispatch("alp/workspace.project.pick") ? undefined : DECLINED;
      }
      useKeyboardShortcutsStore
        .getState()
        .setCommandCenterOpen(true, { sublistId: COMMAND_CENTER_FILES_SUBLIST_ID });
    },
    "alp/command-center.archived": () => {
      useKeyboardShortcutsStore.getState().showCommandCenterTab("archived");
    },
    "alp/shortcuts-dialog.toggle": () => {
      const store = useKeyboardShortcutsStore.getState();
      store.setShortcutsDialogOpen(!store.shortcutsDialogOpen);
    },
    "alp/theme.cycle": () => shell.cycleTheme(),
    // A focused workspace takes both sidebars first; elsewhere only the agent list exists.
    "alp/sidebar.toggle.left": () => shell.toggleAgentList(),
    "alp/sidebar.toggle.both": () => shell.toggleAgentList(),
    "alp/workspace.navigate.index": ({ index }) => {
      if (index === undefined) return DECLINED;
      return jumpTo(sidebarTargets()[index - 1] ?? null);
    },
    "alp/workspace.previous": () => jumpRelative(-1),
    "alp/workspace.next": () => jumpRelative(1),
    "alp/workspace.switcher.next": () => cycleSwitcher(1),
    "alp/workspace.switcher.previous": () => cycleSwitcher(-1),
  };
}

/** Leaves Settings for the workspace it was opened from, or the new workspace screen. */
export function returnFromSettings(shell: Pick<AppShell, "navigateToLastWorkspace" | "router">) {
  if (!shell.navigateToLastWorkspace()) {
    shell.router.replace(buildNewWorkspaceRoute());
  }
}
