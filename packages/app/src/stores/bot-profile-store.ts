import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { validateBotIcon } from "@/bot/bot-icon";
import type { BotMemoryProfile } from "@/bot/bot-memory";
import { validateBotName } from "@/bot/bot-name";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const BOT_PROFILE_STORAGE_KEY = "bot-profile";

const BotProfilePersistedStateSchema = z.object({
  name: z.string().nullable(),
  // Added after v1 shipped: absent in an older profile, which keeps loading with no icon.
  icon: z.string().nullable().optional(),
  iconDecided: z.boolean().optional(),
  directoryByHost: z.record(z.string(), z.string()),
  // Added later: absent in an older profile.
  botHostId: z.string().nullable().optional(),
});

interface BotProfileState {
  /** What the user named the Bot, set once and kept for this app profile across workspaces. */
  name: string | null;
  /** The emoji the user picked for the Bot; null shows the name's first letter instead. */
  icon: string | null;
  /** True once the user picked an icon or skipped, so onboarding stops asking. */
  iconDecided: boolean;
  /** The Bot's own working directory on each host, so the daemon never needs a workspace. */
  directoryByHost: Record<string, string>;
  /** The host that last held a live Bot agent; its autonomy grants live there, even after `/clear`. */
  botHostId: string | null;
  /**
   * Where each host's memory read stands this session (not persisted). The name and icon above
   * are a cache of the host's `MEMORY.md`; a screen must not ask for a name while a read is out.
   */
  hostSync: Record<string, BotHostSyncStatus>;
  /** Stores only a name that passes `validateBotName`; returns whether it was accepted. */
  setName: (raw: string) => boolean;
  /** Stores a single emoji; a blank value clears the icon. Returns whether it was accepted. */
  setIcon: (raw: string) => boolean;
  /** Settles the icon question with no icon, so the row shows the name's first letter. */
  skipIcon: () => void;
  setDirectory: (serverId: string, directory: string) => void;
  setBotHost: (serverId: string) => void;
  /** Replaces the cached identity with what the host's memory says. */
  applyHostProfile: (profile: BotMemoryProfile) => void;
  setHostSync: (serverId: string, status: BotHostSyncStatus) => void;
}

export type BotHostSyncStatus = "loading" | "ready" | "failed";

export const useBotProfileStore = create<BotProfileState>()(
  persist(
    (set) => ({
      name: null,
      icon: null,
      iconDecided: false,
      directoryByHost: {},
      botHostId: null,
      hostSync: {},
      setName: (raw) => {
        const result = validateBotName(raw);
        if (!result.ok) return false;
        set({ name: result.name });
        return true;
      },
      setIcon: (raw) => {
        if (raw.trim().length === 0) {
          set({ icon: null, iconDecided: true });
          return true;
        }
        const result = validateBotIcon(raw);
        if (!result.ok) return false;
        set({ icon: result.icon, iconDecided: true });
        return true;
      },
      skipIcon: () => set({ icon: null, iconDecided: true }),
      setDirectory: (serverId, directory) =>
        set((state) => ({ directoryByHost: { ...state.directoryByHost, [serverId]: directory } })),
      setBotHost: (serverId) =>
        set((state) => (state.botHostId === serverId ? state : { botHostId: serverId })),
      applyHostProfile: (profile) =>
        set({ name: profile.name, icon: profile.icon, iconDecided: profile.iconDecided }),
      setHostSync: (serverId, status) =>
        set((state) => ({ hostSync: { ...state.hostSync, [serverId]: status } })),
    }),
    {
      name: BOT_PROFILE_STORAGE_KEY,
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, BotProfilePersistedStateSchema),
      partialize: (state) => ({
        name: state.name,
        icon: state.icon,
        iconDecided: state.iconDecided,
        directoryByHost: state.directoryByHost,
        botHostId: state.botHostId,
      }),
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

/**
 * Resolves once the persisted profile has been read. A sync that starts before it sees no
 * remembered Bot directory and asks the host to create it again.
 */
export function whenBotProfileHydrated(): Promise<void> {
  if (useBotProfileStore.persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useBotProfileStore.persist.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
}
