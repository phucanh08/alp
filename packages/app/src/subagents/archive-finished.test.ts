import { describe, expect, it } from "vitest";
import { createArchiveFinishedSubagents, type ManagedSubagentSnapshot } from "./archive-finished";
import type { AlpSubagentRow, ProviderSubagentRow } from "./select";

function alp(id: string, status: AlpSubagentRow["status"] = "idle"): AlpSubagentRow {
  return {
    kind: "alp",
    address: { serverId: "server-1", agentId: id },
    id,
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    turn:
      status === "running"
        ? { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null }
        : { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function provider(
  id: string,
  status: ProviderSubagentRow["status"] = "completed",
): ProviderSubagentRow {
  return {
    kind: "provider",
    id,
    parentAgentId: "parent",
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function managed(
  id: string,
  status: ManagedSubagentSnapshot["status"] = "idle",
  overrides: Partial<ManagedSubagentSnapshot> = {},
): ManagedSubagentSnapshot {
  return {
    id,
    status,
    parentAgentId: "parent",
    archivedAt: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("createArchiveFinishedSubagents", () => {
  it("dispatches provider and Alp finished rows in parallel in one synchronous turn without a progress ticker", async () => {
    const settledFirst = deferred<void>();
    const settledSecond = deferred<void>();
    const providerBatch = deferred<{
      archivedIds: string[];
      skippedIds: string[];
      dismissedIds: string[];
      failures: Array<{ id: string; error: unknown }>;
    }>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
      ["resumed", managed("resumed", "running")],
    ]);
    const events: string[] = [];
    const statusSnapshots: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [provider("native"), alp("first"), alp("second", "error"), alp("resumed")],
      {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagentsBatch: (items) => {
          events.push(`alp-batch:${items.map((item) => item.address.agentId).join(",")}`);
        },
        whenManagedSubagentSettled: ({ agentId: id }) =>
          id === "first" ? settledFirst.promise : settledSecond.promise,
        archiveProviderSubagents: (ids) => {
          events.push(`provider-batch:${ids.join(",")}`);
          return providerBatch.promise;
        },
      },
    );
    archive.subscribe(() => {
      statusSnapshots.push(archive.getState().status.kind);
    });

    const operation = archive.archiveFinished();
    // Both batches are dispatched synchronously in the same turn with zero 1/N archiving state.
    expect(events).toEqual(["alp-batch:first,second", "provider-batch:native"]);
    expect(archive.getState()).toEqual({ eligibleCount: 4, status: { kind: "idle" } });

    settledFirst.resolve();
    settledSecond.resolve();
    providerBatch.resolve({
      archivedIds: ["native"],
      skippedIds: [],
      dismissedIds: [],
      failures: [],
    });

    await expect(operation).resolves.toEqual({
      archivedAlpIds: ["first", "second"],
      archivedProviderIds: ["native"],
      dismissedProviderIds: [],
      skippedAlpIds: ["resumed"],
      skippedProviderIds: [],
      failures: [],
    });
    expect(statusSnapshots.includes("archiving")).toBe(false);
    expect(archive.getState()).toEqual({ eligibleCount: 4, status: { kind: "idle" } });
  });

  it("rolls back only failed rows, retains retry state for retryable failures, and resets on eligible-set change", async () => {
    const firstSettled = deferred<void>();
    const secondSettled = deferred<void>();
    const retrySettled = deferred<void>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const calls: string[][] = [];
    const errors: unknown[] = [];
    const firstError = new Error("first failed");
    let attempt = 0;

    const archive = createArchiveFinishedSubagents([alp("first"), alp("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        attempt += 1;
        calls.push(items.map((item) => item.address.agentId));
        if (attempt === 1) {
          queueMicrotask(() => {
            items[0]?.onError(firstError);
            firstSettled.resolve();
            secondSettled.resolve();
          });
          return;
        }
        const retryError = new Error("retry failed");
        queueMicrotask(() => {
          items[0]?.onError(retryError);
          retrySettled.resolve();
        });
      },
      whenManagedSubagentSettled: ({ agentId: id }) => {
        if (attempt !== 1) return retrySettled.promise;
        return id === "first" ? firstSettled.promise : secondSettled.promise;
      },
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
      reportError: (error) => errors.push(error),
    });

    const firstAttempt = archive.archiveFinished();
    archive.setRows([alp("second")]);
    await expect(firstAttempt).resolves.toEqual({
      archivedAlpIds: ["second"],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [{ id: "first", error: firstError }],
    });
    expect(errors).toEqual([firstError]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });

    archive.setRows([alp("first")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });

    archive.setRows([alp("first", "error")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });

    const retryAttempt = archive.archiveFinished();
    expect(calls).toEqual([["first", "second"], ["first"]]);
    const retryResult = await retryAttempt;
    expect(retryResult.failures).toHaveLength(1);
    expect(retryResult.failures[0]?.id).toBe("first");

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    archive.setRows([alp("first"), alp("later")]);
    expect(archive.getState()).toEqual({ eligibleCount: 2, status: { kind: "idle" } });
  });

  it("keeps retained failure for eligible status changes and row reorder, then resets on membership change", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const archive = createArchiveFinishedSubagents([alp("first"), alp("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        for (const item of items) {
          item.onError(item.address.agentId === "first" ? firstError : secondError);
        }
      },
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([alp("first"), alp("second")]);

    archive.setRows([alp("second", "error"), alp("first", "error")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 2,
      status: { kind: "failed", failedCount: 2, totalCount: 2 },
    });

    archive.setRows([alp("second", "error")]);
    expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
  });

  it("clears retry state when the authoritative failed child is running", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([alp("failed")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        current.set("failed", managed("failed", "running"));
        items[0]?.onError(new Error("archive failed"));
      },
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([alp("failed", "running")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: [],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [],
    });
  });

  it("clears retry state when the authoritative failed child is initializing", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([alp("failed")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        current.set("failed", managed("failed", "initializing"));
        items[0]?.onError(new Error("archive failed"));
      },
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([alp("failed", "initializing")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: [],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [],
    });
  });

  it.each([
    ["is missing", (current: Map<string, ManagedSubagentSnapshot>) => current.delete("failed")],
    [
      "is archived",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { archivedAt: new Date() })),
    ],
    [
      "belongs to a different parent",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { parentAgentId: "other-parent" })),
    ],
  ])(
    "clears retry state when the authoritative failed child %s",
    async (_label, updateSnapshot) => {
      const error = new Error("archive failed");
      const current = new Map([["failed", managed("failed")]]);
      const archive = createArchiveFinishedSubagents([alp("failed")], {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagentsBatch: (items) => {
          updateSnapshot(current);
          items[0]?.onError(error);
        },
        whenManagedSubagentSettled: async () => undefined,
        archiveProviderSubagents: async () => ({
          archivedIds: [],
          skippedIds: [],
          dismissedIds: [],
          failures: [],
        }),
      });

      await expect(archive.archiveFinished()).resolves.toEqual({
        archivedAlpIds: [],
        archivedProviderIds: [],
        dismissedProviderIds: [],
        skippedAlpIds: [],
        skippedProviderIds: [],
        failures: [{ id: "failed", error }],
      });
      expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
    },
  );

  it("retains only eligible rolled-back failures and retries only those children", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const calls: string[][] = [];
    let attempt = 0;
    const archive = createArchiveFinishedSubagents([alp("first"), alp("second")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        attempt += 1;
        calls.push(items.map((item) => item.address.agentId));
        if (attempt === 1) {
          items[0]?.onError(firstError);
          current.set("second", managed("second", "running"));
          items[1]?.onError(secondError);
        }
      },
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await expect(operation).resolves.toEqual({
      archivedAlpIds: [],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [
        { id: "first", error: firstError },
        { id: "second", error: secondError },
      ],
    });
    archive.setRows([alp("first"), alp("second", "running")]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: ["first"],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [],
    });
    expect(calls).toEqual([["first", "second"], ["first"]]);
  });

  it("rechecks each managed child and skips resumed, missing, archived, reparented, running, and initializing rows", async () => {
    const rows = [
      alp("first"),
      alp("resumed"),
      alp("missing"),
      alp("archived"),
      alp("reparented"),
      alp("running"),
      alp("initializing"),
    ];
    const current = new Map<string, ManagedSubagentSnapshot>([
      ["first", managed("first")],
      ["resumed", managed("resumed", "running")],
      ["archived", managed("archived", "idle", { archivedAt: new Date() })],
      ["reparented", managed("reparented", "idle", { parentAgentId: "other-parent" })],
      ["running", managed("running", "running")],
      ["initializing", managed("initializing", "initializing")],
    ]);
    const archived: string[] = [];
    const archive = createArchiveFinishedSubagents(rows, {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: (items) => {
        archived.push(...items.map((item) => item.address.agentId));
      },
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: ["first"],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: ["resumed", "missing", "archived", "reparented", "running", "initializing"],
      skippedProviderIds: [],
      failures: [],
    });

    expect(archived).toEqual(["first"]);
    expect(archive.getState()).toEqual({ eligibleCount: 7, status: { kind: "idle" } });
  });

  it("records provider failure retry state and reports error while leaving succeeded Alp rows archived", async () => {
    const providerError = new Error("provider archive failed");
    const errors: unknown[] = [];
    const current = new Map([["managed-ok", managed("managed-ok")]]);
    const archive = createArchiveFinishedSubagents([alp("managed-ok"), provider("native-fail")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagentsBatch: () => undefined,
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async (ids) => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: ids.map((id) => ({ id, error: providerError })),
      }),
      reportError: (error) => errors.push(error),
    });

    const outcome = await archive.archiveFinished();
    expect(outcome).toEqual({
      archivedAlpIds: ["managed-ok"],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [{ id: "native-fail", error: providerError }],
    });
    expect(errors).toEqual([providerError]);
    expect(archive.getState()).toEqual({
      eligibleCount: 2,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
  });

  it("supports legacy local dismissal on older daemons without providerSubagentArchive", async () => {
    const finished = provider("finished");
    const running = provider("running", "running");
    const dismissed: string[][] = [];
    const archive = createArchiveFinishedSubagents([finished, running], {
      parentAgentId: "parent",
      getManagedSubagent: () => undefined,
      archiveManagedSubagentsBatch: () => undefined,
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async (ids) => {
        dismissed.push([...ids]);
        return {
          archivedIds: [],
          skippedIds: [],
          dismissedIds: [...ids],
          failures: [],
        };
      },
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: [],
      archivedProviderIds: [],
      dismissedProviderIds: ["finished"],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [],
    });

    expect(dismissed).toEqual([["finished"]]);
  });
});

describe("closed managed subagents", () => {
  it("counts a closed child as finished", () => {
    const archive = createArchiveFinishedSubagents([alp("closed-child", "closed")], {
      parentAgentId: "parent",
      getManagedSubagent: () => undefined,
      archiveManagedSubagentsBatch: () => undefined,
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    expect(archive.getState().eligibleCount).toBe(1);
  });

  it("archives a closed child instead of skipping it", async () => {
    const current = new Map([
      ["closed-child", managed("closed-child", "closed")],
      ["idle-child", managed("idle-child")],
    ]);
    const archived: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [alp("closed-child", "closed"), alp("idle-child")],
      {
        parentAgentId: "parent",
        getManagedSubagent: ({ agentId }) => current.get(agentId),
        archiveManagedSubagentsBatch: (items) => {
          archived.push(...items.map((item) => item.address.agentId));
        },
        whenManagedSubagentSettled: async () => undefined,
        archiveProviderSubagents: async () => ({
          archivedIds: [],
          skippedIds: [],
          dismissedIds: [],
          failures: [],
        }),
      },
    );

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: ["closed-child", "idle-child"],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: [],
      skippedProviderIds: [],
      failures: [],
    });
    expect(archived).toEqual(["closed-child", "idle-child"]);
  });

  it("still skips a closed child that was resumed and is running by archive time", async () => {
    const current = new Map([["closed-child", managed("closed-child", "running")]]);
    const archive = createArchiveFinishedSubagents([alp("closed-child", "closed")], {
      parentAgentId: "parent",
      getManagedSubagent: ({ agentId }) => current.get(agentId),
      archiveManagedSubagentsBatch: () => undefined,
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedAlpIds: [],
      archivedProviderIds: [],
      dismissedProviderIds: [],
      skippedAlpIds: ["closed-child"],
      skippedProviderIds: [],
      failures: [],
    });
  });

  it("still skips a closed child that has live background work", async () => {
    const active = { ...alp("closed-child", "closed"), backgroundWork: { count: 1 } };
    const archive = createArchiveFinishedSubagents([active], {
      parentAgentId: "parent",
      getManagedSubagent: () => undefined,
      archiveManagedSubagentsBatch: () => undefined,
      whenManagedSubagentSettled: async () => undefined,
      archiveProviderSubagents: async () => ({
        archivedIds: [],
        skippedIds: [],
        dismissedIds: [],
        failures: [],
      }),
    });

    expect(archive.getState().eligibleCount).toBe(0);
  });
});

it("keeps a child that waits on agents it started out of Archive finished, then rechecks before archiving", async () => {
  const awaiting = { ...alp("awaiting"), waitingOn: 1 };
  const current = new Map([
    ["awaiting", managed("awaiting", "idle", { waitingOn: 1 })],
    ["done", managed("done")],
  ]);
  const archive = createArchiveFinishedSubagents([awaiting, alp("done")], {
    parentAgentId: "parent",
    getManagedSubagent: ({ agentId }) => current.get(agentId),
    archiveManagedSubagentsBatch: () => undefined,
    whenManagedSubagentSettled: async () => undefined,
    archiveProviderSubagents: async () => ({
      archivedIds: [],
      skippedIds: [],
      dismissedIds: [],
      failures: [],
    }),
  });

  expect(archive.getState().eligibleCount).toBe(1);

  const stale = createArchiveFinishedSubagents([alp("done")], {
    parentAgentId: "parent",
    getManagedSubagent: () => managed("done", "idle", { waitingOn: 2 }),
    archiveManagedSubagentsBatch: () => undefined,
    whenManagedSubagentSettled: async () => undefined,
    archiveProviderSubagents: async () => ({
      archivedIds: [],
      skippedIds: [],
      dismissedIds: [],
      failures: [],
    }),
  });
  expect(await stale.archiveFinished()).toMatchObject({
    archivedAlpIds: [],
    skippedAlpIds: ["done"],
  });
});

it("excludes live background work and rechecks it before dispatching batch archive", async () => {
  const active = { ...alp("active"), backgroundWork: { count: 1 } };
  const current = new Map([
    ["first", managed("first")],
    ["later", managed("later")],
    ["active", managed("active", "idle", { backgroundWork: { count: 1 } })],
  ]);
  const calls: string[] = [];
  const archive = createArchiveFinishedSubagents([alp("first"), alp("later"), active], {
    parentAgentId: "parent",
    getManagedSubagent: ({ agentId }) => current.get(agentId),
    archiveManagedSubagentsBatch: (items) => {
      calls.push(...items.map((item) => item.address.agentId));
    },
    whenManagedSubagentSettled: async () => undefined,
    archiveProviderSubagents: async () => ({
      archivedIds: [],
      skippedIds: [],
      dismissedIds: [],
      failures: [],
    }),
  });
  expect(archive.getState().eligibleCount).toBe(2);
  current.set("later", managed("later", "idle", { backgroundWork: { count: 1 } }));
  expect(await archive.archiveFinished()).toMatchObject({
    archivedAlpIds: ["first"],
    skippedAlpIds: ["later"],
  });
  expect(calls).toEqual(["first"]);
});
