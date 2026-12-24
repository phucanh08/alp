import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import {
  createWorkspaceLayoutStore,
  collectAllPanes,
  collectAllTabs,
  findPaneContainingTab,
  selectExplorerSidebarPaneId,
} from "./workspace-layout-store";
import { WorkspaceLayoutPersistedStateSchemaV0203 } from "./workspace-layout-storage-0.20.3.fixture";
import { ensureBotTab } from "../screens/workspace/workspace-bot-variant";
import { deriveWorkspacePaneState } from "../screens/workspace/workspace-pane-state";
import { selectVisibleAgentIds } from "../screens/workspace/visible-agent-ids";

Object.assign(globalThis, { indexedDB, IDBKeyRange });

it("skips unchanged reconciliations and immediately saves real layout changes", async () => {
  const values = new Map<string, string>();
  let writes = 0;
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      writes += 1;
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const workspaceKey = "server:workspace";
  const openAgent = (agentId: string) =>
    store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId },
      intent: "reveal",
    });
  openAgent("agent-1");
  const layout = store.getState().layoutByWorkspace[workspaceKey];
  const writesBefore = writes;
  expect(writesBefore).toBe(1);
  for (let index = 0; index < 50; index += 1) {
    store.getState().reconcileTabs(workspaceKey, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["agent-1"],
      autoOpenAgentIds: ["agent-1"],
      knownTerminalIds: [],
      standaloneTerminalIds: [],
    });
  }
  expect(store.getState().layoutByWorkspace[workspaceKey]).toBe(layout);
  expect(writes).toBe(writesBefore);

  openAgent("agent-2");
  expect(writes).toBe(writesBefore + 1);
  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();
  expect(restored.getState().layoutByWorkspace[workspaceKey]).toEqual(
    store.getState().layoutByWorkspace[workspaceKey],
  );
});

it("hydrates a saved preview collision and persists the repaired identities", async () => {
  const workspaceKey = "server:workspace";
  const duplicateId = "file_a.ts";
  const values = new Map([
    [
      "workspace-layout-state",
      JSON.stringify({
        version: 2,
        state: {
          layoutByWorkspace: {
            [workspaceKey]: {
              root: {
                kind: "group",
                group: {
                  id: "split",
                  direction: "horizontal",
                  sizes: [0.5, 0.5],
                  children: [
                    { id: "main", path: "b.ts" },
                    { id: "right", path: "a.ts" },
                  ].map(({ id, path }) => ({
                    kind: "pane",
                    pane: {
                      id,
                      tabIds: [duplicateId],
                      focusedTabId: duplicateId,
                      tabs: [{ tabId: duplicateId, target: { kind: "file", path }, createdAt: 1 }],
                    },
                  })),
                },
              },
              focusedPaneId: "right",
            },
          },
        },
      }),
    ],
  ]);
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const layout = store.getState().layoutByWorkspace[workspaceKey];
  const tabs = collectAllTabs(layout.root);

  expect(tabs.filter((tab) => tab.target.kind === "file").map((tab) => tab.tabId)).toEqual([
    "file_b.ts",
    "file_a.ts",
  ]);
  expect(
    deriveWorkspacePaneState({ layout, tabs, paneId: "main" }).activeTab?.descriptor.target,
  ).toEqual({
    kind: "file",
    path: "b.ts",
  });
  expect(
    deriveWorkspacePaneState({ layout, tabs, paneId: "right" }).activeTab?.descriptor.target,
  ).toEqual({
    kind: "file",
    path: "a.ts",
  });
  store.getState().focusTab(workspaceKey, "file_b.ts");
  expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBe("main");

  const reloaded = createWorkspaceLayoutStore(undefined, storage);
  await reloaded.persist.rehydrate();
  expect(reloaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    store.getState().layoutByWorkspace[workspaceKey],
  );
});

it("keeps the saved layout when the shell publishes its layout mode before hydration", async () => {
  const values = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const workspaceKey = "server:workspace";
  const saved = createWorkspaceLayoutStore(undefined, storage);
  await saved.persist.rehydrate();
  saved.getState().openTab({
    workspaceKey,
    target: { kind: "file", path: "notes.md" },
    intent: "reveal",
  });

  // A page load: the shell publishes its mode from the first commit, before the read settles.
  const loaded = createWorkspaceLayoutStore(undefined, storage);
  loaded.getState().setLayoutMode("single-pane");
  await new Promise<void>((resolve) => loaded.persist.onFinishHydration(() => resolve()));
  expect(loaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    saved.getState().layoutByWorkspace[workspaceKey],
  );

  // Leaving the page before any other layout change must not lose the tabs.
  const reloaded = createWorkspaceLayoutStore(undefined, storage);
  await reloaded.persist.rehydrate();
  expect(reloaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    saved.getState().layoutByWorkspace[workspaceKey],
  );
});

it("keeps every saved layout when a draft tab's setup carries a nested provider option", async () => {
  const values = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  store.getState().openTab({
    workspaceKey: "server:kept",
    target: { kind: "agent", agentId: "agent-1" },
    intent: "reveal",
  });
  store.getState().openTab({
    workspaceKey: "server:forked",
    target: {
      kind: "draft",
      draftId: "draft-1",
      setup: {
        provider: "codex",
        cwd: "/repo",
        modeId: null,
        model: null,
        thinkingOptionId: null,
        providerOptions: { sandbox_workspace_write: { network_access: true }, max_turns: 3 },
      },
    },
    intent: "reveal",
  });

  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();

  expect(Object.keys(restored.getState().layoutByWorkspace).sort()).toEqual([
    "server:forked",
    "server:kept",
  ]);
  expect(JSON.stringify(restored.getState().layoutByWorkspace["server:forked"])).toContain(
    "network_access",
  );
});

it.each([1, 2])(
  "restores the agent pane after parked focus in storage version %i",
  async (version) => {
    const values = new Map<string, string>();
    const storage: StateStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    };
    const key = "host:workspace";
    const source = createWorkspaceLayoutStore(undefined, storage);
    await source.persist.rehydrate();
    source.getState().setLayoutMode("compact");
    source.getState().openTab({
      workspaceKey: key,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
    });
    source.getState().unfocusPane(key);
    expect(source.getState().layoutByWorkspace[key].focusedPaneId).toBeNull();
    const persisted = JSON.parse(values.get("workspace-layout-state")!);
    persisted.version = version;
    values.set("workspace-layout-state", JSON.stringify(persisted));
    const restored = createWorkspaceLayoutStore(undefined, storage);
    restored.getState().setLayoutMode("compact");
    await restored.persist.rehydrate();
    restored.getState().reconcileTabs(key, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["agent-a"],
      autoOpenAgentIds: ["agent-a"],
      knownTerminalIds: [],
      standaloneTerminalIds: [],
    });
    const layout = restored.getState().layoutByWorkspace[key];
    const tabs = collectAllTabs(layout.root);
    const restoredExplorerId = selectExplorerSidebarPaneId(restored.getState(), key);
    const main = deriveWorkspacePaneState({ layout, tabs });
    const visible = selectVisibleAgentIds({
      layout,
      tabs,
      routeFocused: true,
      focusedPaneOnly: true,
      explorerPaneId: restoredExplorerId,
      explorerVisible: false,
    });
    expect(layout.focusedPaneId).toBe("main");
    expect(main.activeTab?.descriptor.target).toEqual({ kind: "agent", agentId: "agent-a" });
    expect(main.tabs.map((t) => t.descriptor.kind)).toEqual(["agent"]);
    expect(visible).toEqual(["agent-a"]);
  },
);

it("hydrates legacy plugin tabs without params or identityKey and round-trips parameterized plugin tabs", async () => {
  const workspaceKey = "server:workspace";
  const values = new Map([
    [
      "workspace-layout-state",
      JSON.stringify({
        version: 2,
        state: {
          layoutByWorkspace: {
            [workspaceKey]: {
              root: {
                kind: "pane",
                pane: {
                  id: "main",
                  tabIds: ["plugin_workspace_6_review_8_overview"],
                  focusedTabId: "plugin_workspace_6_review_8_overview",
                  tabs: [
                    {
                      tabId: "plugin_workspace_6_review_8_overview",
                      target: {
                        kind: "plugin",
                        pluginId: "review",
                        panelId: "overview",
                        context: "workspace",
                      },
                      createdAt: 1,
                    },
                  ],
                },
              },
              focusedPaneId: "main",
            },
          },
        },
      }),
    ],
  ]);
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  expect(collectAllTabs(store.getState().layoutByWorkspace[workspaceKey].root)[0]?.target).toEqual({
    kind: "plugin",
    pluginId: "review",
    panelId: "overview",
    context: "workspace",
  });

  store.getState().openTab({
    workspaceKey,
    target: {
      kind: "plugin",
      pluginId: "review",
      panelId: "pr",
      context: "workspace",
      params: { prNumber: 42, commentId: "c1" },
      identityKey: "42",
    },
    intent: "reveal",
  });
  store.getState().openTab({
    workspaceKey,
    target: {
      kind: "plugin",
      pluginId: "review",
      panelId: "notes",
      context: "agent",
      agentId: "agent-1",
      params: { line: 9 },
      identityKey: "agent-1:9",
    },
    intent: "reveal",
  });

  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();
  expect(
    collectAllTabs(restored.getState().layoutByWorkspace[workspaceKey].root).map(
      (tab) => tab.target,
    ),
  ).toEqual(
    expect.arrayContaining([
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "overview",
        context: "workspace",
      },
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 42, commentId: "c1" },
        identityKey: "42",
      },
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "notes",
        context: "agent",
        agentId: "agent-1",
        params: { line: 9 },
        identityKey: "agent-1:9",
      },
    ]),
  );
});

describe("the Bot tab and the saved layout", () => {
  const SESSION = "server:session";
  const BOT = "server:bot-directory";
  const BOT_TAB = "bot_default";

  function memory() {
    const values = new Map<string, string>();
    const storage: StateStorage = {
      getItem: (name) => values.get(name) ?? null,
      setItem: (name, value) => {
        values.set(name, value);
      },
      removeItem: (name) => {
        values.delete(name);
      },
    };
    return { values, storage };
  }

  async function openStore(storage: StateStorage) {
    const store = createWorkspaceLayoutStore(undefined, storage);
    await store.persist.rehydrate();
    return store;
  }

  type Store = Awaited<ReturnType<typeof openStore>>;

  function savedState(values: Map<string, string>): unknown {
    const raw = values.get("workspace-layout-state");
    if (!raw) throw new Error("nothing saved");
    return (JSON.parse(raw) as { state: unknown }).state;
  }

  /** Each ordinary pane's tabs in order, with the pane's selected tab. */
  function panes(store: Store, workspaceKey: string) {
    const layout = store.getState().layoutByWorkspace[workspaceKey];
    return collectAllPanes(layout.root)
      .map((pane) => ({
        tabIds: pane.tabIds.filter((id) => id !== "files" && id !== "changes_tree"),
        focusedTabId: pane.focusedTabId,
      }))
      .filter((pane) => pane.tabIds.length > 0);
  }

  function focusedTabId(store: Store, workspaceKey: string): string | null {
    const layout = store.getState().layoutByWorkspace[workspaceKey];
    const pane = collectAllPanes(layout.root).find((entry) => entry.id === layout.focusedPaneId);
    return pane?.focusedTabId ?? null;
  }

  function paneIdOf(store: Store, tabId: string): string {
    const pane = findPaneContainingTab(store.getState().layoutByWorkspace[BOT].root, tabId);
    if (!pane) throw new Error(`no pane holds ${tabId}`);
    return pane.id;
  }

  it("writes no Bot tab, so 0.20.3 and 0.23.0-beta.1 accept the saved layout", async () => {
    const { values, storage } = memory();
    const store = await openStore(storage);
    store.getState().openTab({
      workspaceKey: SESSION,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    ensureBotTab(store.getState, BOT, "default");
    store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    const browserTab = store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "browser", browserId: "browser-1" },
      intent: "reveal",
      parentTabId: BOT_TAB,
    });
    store.getState().splitPane(BOT, {
      tabId: browserTab!,
      targetPaneId: paneIdOf(store, BOT_TAB),
      position: "right",
    });

    const saved = savedState(values);
    const old = WorkspaceLayoutPersistedStateSchemaV0203.safeParse(saved);
    expect(old.error?.issues ?? []).toEqual([]);
    const layouts = Object.values(old.data?.layoutByWorkspace ?? {});
    const tabs = layouts.flatMap((layout) => collectAllTabs(layout.root));
    const kinds = tabs.map((tab) => tab.target.kind);
    expect(kinds).not.toContain("bot");
    const parentLinks = layouts.flatMap((layout) =>
      Object.entries(layout.parentTabIdByTabId ?? {}).flat(),
    );
    expect(parentLinks).not.toContain(BOT_TAB);
  });

  it("brings the Bot tab back first, in its pane and focused, when it was the focused tab", async () => {
    const { storage } = memory();
    const store = await openStore(storage);
    ensureBotTab(store.getState, BOT, "default");
    store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    const browserTab = store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "browser", browserId: "browser-1" },
      intent: "reveal",
    });
    store.getState().splitPane(BOT, {
      tabId: browserTab!,
      targetPaneId: paneIdOf(store, BOT_TAB),
      position: "right",
    });
    store.getState().focusTab(BOT, BOT_TAB);
    const before = panes(store, BOT);
    expect(before).toEqual([
      { tabIds: [BOT_TAB, "file_notes.md"], focusedTabId: BOT_TAB },
      { tabIds: [browserTab], focusedTabId: browserTab },
    ]);

    const restored = await openStore(storage);
    expect(ensureBotTab(restored.getState, BOT, "default")).toBeNull();

    expect(panes(restored, BOT)).toEqual(before);
    expect(focusedTabId(restored, BOT)).toBe(BOT_TAB);
  });

  it("puts the Bot tab back first without taking focus from the file tab that had it", async () => {
    const { storage } = memory();
    const store = await openStore(storage);
    ensureBotTab(store.getState, BOT, "default");
    const fileTab = store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "terminal", terminalId: "term-1" },
      intent: "reveal",
    });
    store.getState().focusTab(BOT, fileTab!);

    const restored = await openStore(storage);
    expect(ensureBotTab(restored.getState, BOT, "default")).toBe(BOT_TAB);

    expect(panes(restored, BOT)).toEqual([
      { tabIds: [BOT_TAB, fileTab, "terminal_term-1"], focusedTabId: fileTab },
    ]);
    expect(focusedTabId(restored, BOT)).toBe(fileTab);
    expect(restored.getState().focusRequest?.tabId).not.toBe(BOT_TAB);
  });

  it("restores a pane that held only the Bot tab, beside a split that keeps focus", async () => {
    const { values, storage } = memory();
    const store = await openStore(storage);
    ensureBotTab(store.getState, BOT, "default");
    const fileTab = store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    store.getState().splitPane(BOT, {
      tabId: fileTab!,
      targetPaneId: paneIdOf(store, BOT_TAB),
      position: "right",
    });
    store.getState().focusTab(BOT, fileTab!);
    const before = panes(store, BOT);
    expect(before).toEqual([
      { tabIds: [BOT_TAB], focusedTabId: BOT_TAB },
      { tabIds: [fileTab], focusedTabId: fileTab },
    ]);
    expect(WorkspaceLayoutPersistedStateSchemaV0203.safeParse(savedState(values)).success).toBe(
      true,
    );

    const restored = await openStore(storage);
    expect(ensureBotTab(restored.getState, BOT, "default")).toBeNull();

    expect(panes(restored, BOT)).toEqual(before);
    expect(focusedTabId(restored, BOT)).toBe(fileTab);
  });

  it("still reads a Bot tab that a trial build saved, and keeps the other tabs", async () => {
    const { values, storage } = memory();
    const store = await openStore(storage);
    store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });
    const raw = JSON.parse(values.get("workspace-layout-state")!) as {
      state: { layoutByWorkspace: Record<string, { root: unknown }> };
    };
    const visit = (node: unknown): void => {
      const entry = node as {
        kind: string;
        pane?: { tabIds: string[]; tabs: unknown[] };
        group?: { children: unknown[] };
      };
      if (entry.kind === "group") return entry.group!.children.forEach(visit);
      const pane = entry.pane!;
      if (!pane.tabIds.includes("file_notes.md")) return;
      pane.tabIds.unshift(BOT_TAB);
      pane.tabs.unshift({
        tabId: BOT_TAB,
        target: { kind: "bot", botId: "default" },
        createdAt: 1,
      });
    };
    visit(raw.state.layoutByWorkspace[BOT].root);
    values.set("workspace-layout-state", JSON.stringify(raw));

    const restored = await openStore(storage);
    expect(ensureBotTab(restored.getState, BOT, "default")).toBeNull();

    expect(panes(restored, BOT)[0]?.tabIds).toEqual([BOT_TAB, "file_notes.md"]);
  });

  it("keeps every workspace's tabs through a restart", async () => {
    const { storage } = memory();
    const store = await openStore(storage);
    store.getState().openTab({
      workspaceKey: SESSION,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    ensureBotTab(store.getState, BOT, "default");
    store.getState().openTab({
      workspaceKey: BOT,
      target: { kind: "browser", browserId: "browser-1" },
      intent: "reveal",
    });

    const restored = await openStore(storage);
    ensureBotTab(restored.getState, BOT, "default");

    expect(panes(restored, SESSION)).toEqual([
      { tabIds: ["agent_agent-1"], focusedTabId: "agent_agent-1" },
    ]);
    expect(panes(restored, BOT)).toEqual([
      { tabIds: [BOT_TAB, "browser_browser-1"], focusedTabId: "browser_browser-1" },
    ]);
  });
});
