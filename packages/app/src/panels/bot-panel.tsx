import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import invariant from "tiny-invariant";
import { create } from "zustand";
import { resolveBotPresentation, type BotVisual } from "@/bot/bot-presentation";
import type { BotAgentRef } from "@/bot/use-existing-bot-agent";
import { selectAgentStatusBucket } from "@/agent-presentation";
import { ProjectIconView } from "@/components/project-icon-view";
import { usePaneContext } from "@/panels/pane-context";
import { definePanel, type PanelDescriptor, type PanelIconProps } from "@/panels/panel-registry";
import { builtinSidebarNavIcon, builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { useSessionStore } from "@/stores/session-store";
import type { WorkspaceFileOpenRequest } from "@/workspace/file-open";

/**
 * What the Bot screen hands its Bot tab. The screen owns the Bot's state (its first box, its
 * agent, `/clear`), so the tab only shows what the screen built; the tab strip and the panes are
 * the workspace's own.
 */
export interface BotTabValue {
  botId: string;
  name: string | null;
  icon: string | null;
  /** The Bot's current agent, whose running, needs-input or error state the tab shows. */
  agent: BotAgentRef | null;
  /** The Bot's first box before its first message, its agent's chat after. */
  body: ReactElement;
}

const BotTabContext = createContext<BotTabValue | null>(null);
const BotTabFileOpenContext = createContext<((request: WorkspaceFileOpenRequest) => void) | null>(
  null,
);

/**
 * The name, emoji and current agent of each Bot whose screen is open. The tab's title is also read
 * where React context does not reach, such as the phone's tab switcher, which renders in a portal
 * host.
 */
const useBotTabNames = create<
  Record<string, { name: string | null; icon: string | null; agent: BotAgentRef | null }>
>(() => ({}));

export function BotTabProvider({ value, children }: { value: BotTabValue; children: ReactNode }) {
  const { botId, name, icon, agent } = value;
  const agentServerId = agent?.serverId ?? null;
  const agentId = agent?.agentId ?? null;
  useEffect(() => {
    const ref = agentServerId && agentId ? { serverId: agentServerId, agentId } : null;
    useBotTabNames.setState({ [botId]: { name, icon, agent: ref } });
  }, [agentId, agentServerId, botId, icon, name]);
  return <BotTabContext.Provider value={value}>{children}</BotTabContext.Provider>;
}

/** Opens a file the Bot's chat points at as a tab beside it, as an agent tab does. */
export function useBotTabFileOpener(): ((request: WorkspaceFileOpenRequest) => void) | null {
  return useContext(BotTabFileOpenContext);
}

function BotPanel(): ReactElement {
  const { target, openFileInWorkspace } = usePaneContext();
  invariant(target.kind === "bot", "BotPanel requires a bot target");
  const bot = useContext(BotTabContext);
  // Each Bot screen hands only its own Bot; a tab of another Bot shows nothing rather than it.
  if (bot?.botId !== target.botId) return <View style={styles.body} />;
  return (
    <BotTabFileOpenContext.Provider value={openFileInWorkspace}>
      <View style={styles.body} testID="bot-tab-panel">
        {bot.body}
      </View>
    </BotTabFileOpenContext.Provider>
  );
}

function createBotTabIcon(
  visual: Exclude<BotVisual, { kind: "default" }>,
  label: string,
): ComponentType<PanelIconProps> {
  return function BotTabIcon({ size }: PanelIconProps) {
    const box = useMemo(() => [styles.glyph, { width: size, height: size }], [size]);
    const text = useMemo(() => ({ fontSize: size - 2, lineHeight: size }), [size]);
    if (visual.kind === "emoji") {
      return (
        <View style={box}>
          <Text style={text}>{visual.glyph}</Text>
        </View>
      );
    }
    return (
      <ProjectIconView
        iconDataUri={null}
        initial={visual.letter}
        projectViewKey={label}
        size={size}
        textStyle={styles.letter}
      />
    );
  };
}

/**
 * The tab reads as the Bot's sidebar row does: its name, with its emoji or first letter. Its icon
 * carries the state of the Bot's current agent the way an agent's own tab does.
 */
function useBotDescriptor(target: { kind: "bot"; botId: string }): PanelDescriptor {
  const { t } = useTranslation();
  const own = useBotTabNames((state) => state[target.botId] ?? null);
  const agent = own?.agent ?? null;
  const statusBucket = useSessionStore((state) =>
    agent ? selectAgentStatusBucket(state.sessions[agent.serverId], agent.agentId) : null,
  );
  const presentation = resolveBotPresentation({
    name: own?.name ?? null,
    icon: own?.icon ?? null,
    defaultLabel: t(builtinSidebarNavLabelKey("bot")),
  });
  const { label, visual } = presentation;
  const glyph = visual.kind === "emoji" ? visual.glyph : null;
  const letter = visual.kind === "letter" ? visual.letter : null;
  const icon = useMemo<ComponentType<PanelIconProps>>(() => {
    if (glyph !== null) return createBotTabIcon({ kind: "emoji", glyph }, label);
    if (letter !== null) return createBotTabIcon({ kind: "letter", letter }, label);
    return builtinSidebarNavIcon("bot");
  }, [glyph, label, letter]);
  return {
    label,
    subtitle: "",
    tooltip: label,
    titleState: "ready",
    icon,
    statusBucket,
  };
}

export const botPanelRegistration = definePanel("bot", {
  component: BotPanel,
  useDescriptor: useBotDescriptor,
});

const styles = StyleSheet.create({
  body: { flex: 1, minHeight: 0 },
  glyph: { alignItems: "center", justifyContent: "center" },
  letter: { fontSize: 9 },
});
