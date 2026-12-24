import { describe, expect, it } from "vitest";
import {
  collectAllPanes,
  createWorkspaceLayoutStore,
  findPaneContainingTab,
} from "@/stores/workspace-layout-store";
import { ensureBotTab } from "@/screens/workspace/workspace-bot-variant";

const WORKSPACE_KEY = "srv:ws-bot";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: async (key: string) => {
      values.delete(key);
    },
  };
}

async function createStore() {
  const store = createWorkspaceLayoutStore(undefined, memoryStorage());
  await store.persist.rehydrate();
  return store;
}

function mainPaneTabIds(store: Awaited<ReturnType<typeof createStore>>): string[] {
  const layout = store.getState().layoutByWorkspace[WORKSPACE_KEY];
  return [...(collectAllPanes(layout.root)[0]?.tabIds ?? [])];
}

describe("ensureBotTab", () => {
  it("opens the Bot's chat first and in front in a workspace that has no tabs yet", async () => {
    const store = await createStore();

    const tabId = ensureBotTab(store.getState, WORKSPACE_KEY, "default");

    expect(tabId).toBe("bot_default");
    expect(mainPaneTabIds(store)[0]).toBe("bot_default");
    expect(store.getState().layoutByWorkspace[WORKSPACE_KEY].focusedPaneId).toBe(
      findPaneContainingTab(store.getState().layoutByWorkspace[WORKSPACE_KEY].root, "bot_default")
        ?.id,
    );
  });

  it("puts the Bot's chat before tabs the workspace already had", async () => {
    const store = await createStore();
    store.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });

    ensureBotTab(store.getState, WORKSPACE_KEY, "default");

    expect(mainPaneTabIds(store)).toEqual(["bot_default", "file_notes.md"]);
  });

  it("puts the Bot's chat first without taking focus from a file the user is looking at", async () => {
    const store = await createStore();
    const fileTabId = store.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    const focusBefore = store.getState().focusRequest;

    expect(ensureBotTab(store.getState, WORKSPACE_KEY, "default")).toBe("bot_default");

    const layout = store.getState().layoutByWorkspace[WORKSPACE_KEY];
    expect(mainPaneTabIds(store)).toEqual(["bot_default", fileTabId]);
    expect(collectAllPanes(layout.root)[0]?.focusedTabId).toBe(fileTabId);
    expect(store.getState().focusRequest).toBe(focusBefore);
  });

  it("leaves a Bot tab that is there alone, wherever the user moved it", async () => {
    const store = await createStore();
    ensureBotTab(store.getState, WORKSPACE_KEY, "default");
    const fileTabId = store.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    const paneId = collectAllPanes(store.getState().layoutByWorkspace[WORKSPACE_KEY].root)[0]!.id;
    store.getState().reorderTabsInPane(WORKSPACE_KEY, paneId, [fileTabId!, "bot_default"]);

    expect(ensureBotTab(store.getState, WORKSPACE_KEY, "default")).toBeNull();
    expect(mainPaneTabIds(store)).toEqual([fileTabId, "bot_default"]);
  });

  it("brings the Bot's chat back when the layout lost it", async () => {
    const store = await createStore();
    ensureBotTab(store.getState, WORKSPACE_KEY, "default");
    store.getState().closeTab(WORKSPACE_KEY, "bot_default");
    expect(mainPaneTabIds(store)).not.toContain("bot_default");

    expect(ensureBotTab(store.getState, WORKSPACE_KEY, "default")).toBe("bot_default");
    expect(mainPaneTabIds(store)[0]).toBe("bot_default");
  });

  it("keeps each Bot's chat apart: another Bot's tab is not this Bot's", async () => {
    const store = await createStore();
    ensureBotTab(store.getState, WORKSPACE_KEY, "writer");

    expect(ensureBotTab(store.getState, WORKSPACE_KEY, "default")).toBe("bot_default");
  });
});
