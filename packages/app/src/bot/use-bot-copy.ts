import { useMemo } from "react";
import * as Localization from "expo-localization";
import { isWeb } from "@/constants/platform";
import { useAppSettings } from "@/hooks/use-settings";
import { getBotCopy, resolveBotLocale, type BotCopy } from "./bot-copy";

export function useBotCopy(): BotCopy {
  const { settings } = useAppSettings();
  const systemLocales = useMemo(
    () =>
      isWeb && typeof navigator !== "undefined" && navigator.languages.length > 0
        ? [...navigator.languages]
        : Localization.getLocales().map((locale) => locale.languageTag),
    [],
  );
  return getBotCopy(resolveBotLocale(settings.language, systemLocales));
}
