import { router } from "expo-router";
import { useCallback } from "react";
import { buildBotRoute } from "@/utils/host-routes";

/** The Bot is a global screen, independent of the active workspace and of any host. */
export function useOpenBot(): () => void {
  return useCallback(() => {
    router.push(buildBotRoute());
  }, []);
}
