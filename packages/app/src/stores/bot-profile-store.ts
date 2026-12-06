import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { validateBotName } from "@/bot/bot-name";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const BOT_PROFILE_STORAGE_KEY = "bot-profile";

const BotProfilePersistedStateSchema = z.object({
  name: z.string().nullable(),
  directoryByHost: z.record(z.string(), z.string()),
});

interface BotProfileState {
  /** What the user named the Bot, set once and kept for this app profile across workspaces. */
  name: string | null;
  /** The Bot's own working directory on each host, so the daemon never needs a workspace. */
  directoryByHost: Record<string, string>;
  /** Stores only a name that passes `validateBotName`; returns whether it was accepted. */
  setName: (raw: string) => boolean;
  setDirectory: (serverId: string, directory: string) => void;
}

export const useBotProfileStore = create<BotProfileState>()(
  persist(
    (set) => ({
      name: null,
      directoryByHost: {},
      setName: (raw) => {
        const result = validateBotName(raw);
        if (!result.ok) return false;
        set({ name: result.name });
        return true;
      },
      setDirectory: (serverId, directory) =>
        set((state) => ({ directoryByHost: { ...state.directoryByHost, [serverId]: directory } })),
    }),
    {
      name: BOT_PROFILE_STORAGE_KEY,
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, BotProfilePersistedStateSchema),
      partialize: (state) => ({ name: state.name, directoryByHost: state.directoryByHost }),
    },
  ),
);

/** True once the persisted profile has been read; a screen must not ask for a name before. */
export function useBotProfileHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() => useBotProfileStore.persist.hasHydrated());
  useEffect(() => {
    if (useBotProfileStore.persist.hasHydrated()) {
      setHydrated(true);
      return undefined;
    }
    return useBotProfileStore.persist.onFinishHydration(() => setHydrated(true));
  }, []);
  return hydrated;
}
