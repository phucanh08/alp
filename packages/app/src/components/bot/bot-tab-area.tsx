import { useEffect, useMemo, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MenuHeader } from "@/components/headers/menu-header";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { BotAgentRef } from "@/bot/use-existing-bot-agent";
import { useBotWorkspace } from "@/bot/use-bot-workspace";
import { BotTabProvider, type BotTabValue } from "@/panels/bot-panel";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import type { WorkspaceBotVariant } from "@/screens/workspace/workspace-bot-variant";
import {
  WorkspaceDesktopTabsRow,
  WorkspaceTabMeasurementScope,
  type WorkspaceDesktopTabRowItem,
} from "@/screens/workspace/workspace-desktop-tabs-row";
import { WorkspaceScreen } from "@/screens/workspace/workspace-screen";
import { useSessionStore } from "@/stores/session-store";
import { createWorkspaceHostPort, createWorkspaceScreenModel } from "@/workspace/screen-model";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";

interface BotTabAreaProps {
  botId: string;
  /** The host that holds the Bot. */
  serverId: string | null;
  /** The Bot's own directory, when it is known; else its agent's. */
  directory: string | null;
  agent: BotAgentRef | null;
  title: string;
  name: string | null;
  icon: string | null;
  headerRight?: ReactNode;
  /** The Bot's chat, shown in its tab. */
  children: ReactElement;
}

/**
 * The Bot's header and chat with the tab strip an ordinary session has. The tabs are the Bot
 * directory's workspace's own, so files, browser pages and terminals open beside the chat and
 * stay on the Bot screen. Before the Bot's first agent there is no workspace yet: the strip shows
 * the Bot's tab alone, with no `+`.
 */
export function BotTabArea(props: BotTabAreaProps): ReactElement {
  const { botId, name, icon, children, title, headerRight } = props;
  const agentCwd = useSessionStore((state) => {
    if (!props.agent) return null;
    const session = state.sessions[props.agent.serverId];
    return session?.agents.get(props.agent.agentId)?.cwd ?? null;
  });
  const workspace = useBotWorkspace(props.serverId, props.directory || agentCwd);
  const tab = useMemo<BotTabValue>(
    () => ({ botId, name, icon, agent: props.agent, body: children }),
    [botId, children, icon, name, props.agent],
  );
  const variant = useMemo<WorkspaceBotVariant>(
    () => ({ botId, title, headerRight }),
    [botId, headerRight, title],
  );
  return (
    <BotTabProvider value={tab}>
      {workspace ? (
        <BotWorkspace key={workspace.key} workspace={workspace} bot={variant} />
      ) : (
        <View style={styles.fallback}>
          <MenuHeader title={title} rightContent={headerRight} />
          <BotTabRail botId={botId} serverId={props.serverId} />
          <View style={styles.body}>{children}</View>
        </View>
      )}
    </BotTabProvider>
  );
}

function BotWorkspace({
  workspace,
  bot,
}: {
  workspace: WorkspaceRef;
  bot: WorkspaceBotVariant;
}): ReactElement {
  const model = useMemo(
    () => createWorkspaceScreenModel(workspace, createWorkspaceHostPort({ onUserAction: noop })),
    [workspace],
  );
  useEffect(() => () => model.dispose(), [model]);
  return <WorkspaceScreen workspace={workspace} model={model} isFocused bot={bot} />;
}

function noop(): void {}
function noopAsync(): void {}

/** The strip before the Bot has a workspace: the same rail, holding the Bot's tab alone. */
function BotTabRail({ botId, serverId }: { botId: string; serverId: string | null }) {
  ensurePanelsRegistered();
  const isCompact = useIsCompactFormFactor();
  // The rail resolves each tab's title through its workspace; the Bot's tab reads the Bot instead.
  const placeholder = useMemo(
    () => workspaceRef(serverId ?? "local", `bot-${botId}`),
    [botId, serverId],
  );
  const tabs = useMemo<WorkspaceDesktopTabRowItem[]>(() => {
    const tabId = `bot_${botId}`;
    return [
      {
        tab: { key: tabId, tabId, kind: "bot", target: { kind: "bot", botId } },
        isActive: true,
        isCloseHovered: false,
        isClosingTab: false,
      },
    ];
  }, [botId]);
  // A phone shows the tab count in its header instead of a rail; one tab needs neither.
  if (isCompact) return null;
  return (
    <WorkspaceTabMeasurementScope>
      <WorkspaceDesktopTabsRow
        tabs={tabs}
        workspace={placeholder}
        isFocused
        ownsKeyboardShortcuts={false}
        setHoveredCloseTabKey={noop}
        onNavigateTab={noop}
        onCloseTab={noopAsync}
        onCopyResumeCommand={noopAsync}
        onCopyAgentId={noopAsync}
        onCopyTerminalId={noopAsync}
        onReloadAgent={noopAsync}
        onRenameTab={noop}
        onCloseTabsToLeft={noopAsync}
        onCloseTabsToRight={noopAsync}
        onCloseOtherTabs={noopAsync}
        onCreateNewTab={noop}
        onReorderTabs={noop}
        focusModeEnabled={false}
        onExitFocusMode={noop}
        showNewTabButton={false}
      />
    </WorkspaceTabMeasurementScope>
  );
}

const styles = StyleSheet.create({
  fallback: { flex: 1, minHeight: 0 },
  body: { flex: 1, minHeight: 0 },
});
