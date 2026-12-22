import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const STORAGE_KEY = "bot-tasks-column";

const PersistedSchema = z.object({ open: z.boolean() });

interface BotTasksColumnState {
  /** Whether the Việc column is open beside the Bot's chat on a screen wide enough for it. */
  open: boolean;
  setOpen: (open: boolean) => void;
}

/** The user's choice is kept across launches; the column starts open so new tasks are seen. */
export const useBotTasksColumnStore = create<BotTasksColumnState>()(
  persist(
    (set) => ({
      open: true,
      setOpen: (open) => set({ open }),
    }),
    {
      name: STORAGE_KEY,
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: (state) => ({ open: state.open }),
    },
  ),
);
