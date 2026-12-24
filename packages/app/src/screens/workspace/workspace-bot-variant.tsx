import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScreenHeader } from "@/components/headers/screen-header";
import { ScreenTitle } from "@/components/headers/screen-title";
import { SidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import {
  AMBIENT_PLACEMENT,
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  findPaneContainingTab,
  useWorkspaceLayoutStore,
  type WorkspaceLayout,
  type WorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";

/**
 * A workspace shown as a Bot's screen: the Bot's hidden directory, with the Bot's chat as its
 * first tab. The tab strip, the panes and the `+` menu are the workspace's own; the header is the
 * Bot's, and a new chat is not offered, since it would be a chat that is not the Bot.
 */
export interface WorkspaceBotVariant {
  botId: string;
  /** The Bot's name, in place of the workspace's title. */
  title: string;
  /** The Bot's own header buttons, such as its Tasks toggle, in place of the workspace's. */
  headerRight: ReactNode;
}

type BotTabLayoutStore = Pick<
  WorkspaceLayoutStore,
  "layoutByWorkspace" | "openTab" | "reorderTabsInPane"
>;

// Tabs a workspace shows before the user opens anything: no reason to keep focus off the Bot.
const BACKDROP_TAB_KINDS: ReadonlySet<string> = new Set(["new_tab", "files", "changes_tree"]);

/** The tab the user is looking at, when it is one they opened. */
function hasOpenedTabInFocus(layout: WorkspaceLayout | undefined): boolean {
  if (!layout) return false;
  const pane = findPaneById(layout.root, layout.focusedPaneId);
  if (!pane?.focusedTabId) return false;
  const selected = collectAllTabs(layout.root).find((tab) => tab.tabId === pane.focusedTabId);
  return !!selected && !BACKDROP_TAB_KINDS.has(selected.target.kind);
}

/**
 * Puts the Bot's chat in the workspace when it is not there: the first time the Bot screen shows
 * this workspace, after a restart (the saved layout leaves the Bot tab out unless its pane had it
 * selected), and again if a closed pane took it. It goes first in its pane. It comes to the front
 * only when the user is not looking at a tab they opened, so a restart keeps their focus.
 * Returns the tab it added, or null when the Bot already had one.
 */
export function ensureBotTab(
  getState: () => BotTabLayoutStore,
  workspaceKey: string,
  botId: string,
): string | null {
  const target = { kind: "bot", botId } as const;
  const tabId = buildDeterministicWorkspaceTabId(target);
  const layout = getState().layoutByWorkspace[workspaceKey];
  if (layout && findPaneContainingTab(layout.root, tabId)) return null;
  const firstPaneId = layout ? collectAllPanes(layout.root)[0]?.id : undefined;
  const opened =
    hasOpenedTabInFocus(layout) && firstPaneId
      ? getState().openTab({
          workspaceKey,
          target,
          intent: "background",
          placement: { mode: "pane", paneId: firstPaneId },
        })
      : getState().openTab({
          workspaceKey,
          target,
          intent: "reveal",
          placement: AMBIENT_PLACEMENT,
        });
  if (!opened) return null;
  const next = getState().layoutByWorkspace[workspaceKey];
  const pane = next ? findPaneContainingTab(next.root, opened) : null;
  if (pane && pane.tabIds[0] !== opened) {
    getState().reorderTabsInPane(workspaceKey, pane.id, [
      opened,
      ...pane.tabIds.filter((id) => id !== opened),
    ]);
  }
  return opened;
}

/** Keeps the Bot's chat in the workspace's layout while the Bot screen shows it. */
export function useBotTabInLayout(input: {
  bot: WorkspaceBotVariant | undefined;
  workspaceKey: string;
  hydrated: boolean;
  /** The workspace's layout; a change re-checks that the Bot's tab is still there. */
  layout: unknown;
}): void {
  const { workspaceKey, hydrated, layout } = input;
  const botId = input.bot?.botId ?? null;
  useLayoutEffect(() => {
    if (!botId || !hydrated) return;
    ensureBotTab(useWorkspaceLayoutStore.getState, workspaceKey, botId);
  }, [botId, hydrated, layout, workspaceKey]);
}

/** The Bot's title row above its tabs: the same header the Bot screen had before it had tabs. */
export function BotWorkspaceHeader({
  bot,
  actionsInBar,
}: {
  bot: WorkspaceBotVariant;
  /** The window's action bar holds the header buttons instead. */
  actionsInBar: boolean;
}) {
  const left = useMemo(
    () => (
      <>
        <SidebarMenuToggle />
        <ScreenTitle testID="workspace-header-title">{bot.title}</ScreenTitle>
      </>
    ),
    [bot.title],
  );
  const right = useMemo(
    () => (actionsInBar ? null : <View style={styles.right}>{bot.headerRight}</View>),
    [actionsInBar, bot.headerRight],
  );
  return <ScreenHeader left={left} right={right} leftStyle={styles.left} />;
}

const styles = StyleSheet.create((theme) => ({
  left: { gap: theme.spacing[2] },
  right: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));
