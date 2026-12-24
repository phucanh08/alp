import type { BotProfile } from "@alp/protocol/bots";
import { useGlobalSearchParams, usePathname } from "expo-router";
import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { useTranslation } from "react-i18next";
import { DEFAULT_BOT_ID } from "@/bot/bot-agent";
import { orderedBotIds } from "@/bot/bot-list";
import { resolveBotPresentation } from "@/bot/bot-presentation";
import { useBotList } from "@/bot/use-bot-list";
import { useBotCopy } from "@/bot/use-bot-copy";
import { useBotTaskNeedsUserCounts } from "@/bot/use-bot-tasks";
import { useOpenBot } from "@/bot/use-open-bot";
import { BotRowGlyph } from "@/components/sidebar/bot-row-glyph";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { builtinSidebarNavIcon, builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { useBotProfileStore } from "@/stores/bot-profile-store";

interface SidebarBotRowProps {
  /** "compact" in the docked header group, "inline" on the phone's padded top line. */
  variant?: "compact" | "inline";
  onBeforeNavigate?: () => void;
  /** Tasks of this Bot that wait for the user; the row shows the count and a status dot. */
  needsUserCount?: number;
}

/** The count and dot at the right of a Bot's row, from the same tasks as the Việc column. */
function NeedsUserBadge({ count }: { count: number }) {
  return (
    <View style={styles.badge} testID="sidebar-bot-needs-user">
      <Text style={styles.badgeCount}>{count}</Text>
      <View style={styles.badgeDot} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  badge: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  badgeCount: { color: theme.colors.statusWarning, fontSize: theme.fontSize.sm },
  badgeDot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.statusDotWarning,
  },
}));

function routeBotId(raw: string | string[] | undefined): string {
  const id = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return id ? id : DEFAULT_BOT_ID;
}

/** True while `/bot` shows this Bot, so exactly one Bot row is lit. */
function useIsBotOpen(botId: string): boolean {
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ id?: string }>();
  return pathname === "/bot" && routeBotId(params.id) === botId;
}

function BotRow({
  botId,
  name,
  icon,
  variant,
  onBeforeNavigate,
  needsUserCount = 0,
}: SidebarBotRowProps & { botId: string; name: string | null; icon: string | null }) {
  const { t } = useTranslation();
  const copy = useBotCopy();
  const defaultLabel = t(builtinSidebarNavLabelKey("bot"));
  const presentation = useMemo(
    () => resolveBotPresentation({ name, icon, defaultLabel }),
    [name, icon, defaultLabel],
  );
  const leading = useMemo(
    () =>
      presentation.visual.kind === "default" ? undefined : (
        <BotRowGlyph visual={presentation.visual} projectViewKey={presentation.label} />
      ),
    [presentation.label, presentation.visual],
  );
  const openBot = useOpenBot(botId);
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    openBot();
  }, [onBeforeNavigate, openBot]);
  const isActive = useIsBotOpen(botId);
  const trailing = useMemo(
    () => (needsUserCount > 0 ? <NeedsUserBadge count={needsUserCount} /> : undefined),
    [needsUserCount],
  );
  const accessibilityLabel =
    needsUserCount > 0
      ? `${presentation.label}, ${copy.tasks.sidebarNeedsUser(needsUserCount)}`
      : undefined;

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("bot")}
      leading={leading}
      label={presentation.label}
      onPress={handlePress}
      isActive={isActive}
      trailing={trailing}
      accessibilityLabel={accessibilityLabel}
      testID={botId === DEFAULT_BOT_ID ? "sidebar-bot" : `sidebar-bot-${botId}`}
      variant={variant}
    />
  );
}

/** Opens the first Bot, under the name and emoji the user gave it. */
export function SidebarBotRow({
  variant = "inline",
  onBeforeNavigate,
  needsUserCount,
}: SidebarBotRowProps) {
  const name = useBotProfileStore((state) => state.name);
  const icon = useBotProfileStore((state) => state.icon);
  return (
    <BotRow
      botId={DEFAULT_BOT_ID}
      name={name}
      icon={icon}
      variant={variant}
      onBeforeNavigate={onBeforeNavigate}
      needsUserCount={needsUserCount}
    />
  );
}

function SidebarOtherBotRow({
  bot,
  variant,
  onBeforeNavigate,
  needsUserCount,
}: SidebarBotRowProps & { bot: BotProfile }) {
  return (
    <BotRow
      botId={bot.id}
      name={bot.name}
      icon={bot.icon}
      variant={variant}
      onBeforeNavigate={onBeforeNavigate}
      needsUserCount={needsUserCount}
    />
  );
}

/**
 * The Bot item of the sidebar: one row per Bot, in the daemon's order. A host that does not list
 * Bots (an older daemon, no host, offline) leaves the first Bot's row as it always was.
 */
export function SidebarBotRows({ variant = "inline", onBeforeNavigate }: SidebarBotRowProps) {
  const { bots, serverId } = useBotList();
  const counts = useBotTaskNeedsUserCounts(serverId);
  const ids = useMemo(() => orderedBotIds(bots), [bots]);
  const byId = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  return (
    <>
      {ids.map((id) => {
        const bot = byId.get(id);
        return id === DEFAULT_BOT_ID || !bot ? (
          <SidebarBotRow
            key={id}
            variant={variant}
            onBeforeNavigate={onBeforeNavigate}
            needsUserCount={counts.get(id)}
          />
        ) : (
          <SidebarOtherBotRow
            key={id}
            bot={bot}
            variant={variant}
            onBeforeNavigate={onBeforeNavigate}
            needsUserCount={counts.get(id)}
          />
        );
      })}
    </>
  );
}
