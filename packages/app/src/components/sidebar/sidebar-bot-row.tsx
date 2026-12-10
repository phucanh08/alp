import { usePathname } from "expo-router";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { resolveBotPresentation } from "@/bot/bot-presentation";
import { useOpenBot } from "@/bot/use-open-bot";
import { BotRowGlyph } from "@/components/sidebar/bot-row-glyph";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { builtinSidebarNavIcon, builtinSidebarNavLabelKey } from "@/sidebar-nav";
import { useBotProfileStore } from "@/stores/bot-profile-store";

/** Opens the Bot, under the name and emoji the user gave it. */
export function SidebarBotRow({
  variant = "inline",
  onBeforeNavigate,
}: {
  /** "compact" in the docked header group, "inline" on the phone's padded top line. */
  variant?: "compact" | "inline";
  onBeforeNavigate?: () => void;
}) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const name = useBotProfileStore((state) => state.name);
  const icon = useBotProfileStore((state) => state.icon);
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
  const openBot = useOpenBot();
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    openBot();
  }, [onBeforeNavigate, openBot]);

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("bot")}
      leading={leading}
      label={presentation.label}
      onPress={handlePress}
      isActive={pathname === "/bot"}
      testID="sidebar-bot"
      variant={variant}
    />
  );
}
