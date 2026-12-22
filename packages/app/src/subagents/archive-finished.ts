import type { AgentAddress } from "@alp/protocol/addresses";
import type { Agent } from "@/stores/session-store";
import type { SubagentRow } from "./select";

export type ArchiveFinishedStatus =
  | { kind: "idle" }
  | { kind: "failed"; failedCount: number; totalCount: number };

export interface ArchiveFinishedState {
  eligibleCount: number;
  status: ArchiveFinishedStatus;
}

export interface ArchiveFinishedOutcome {
  archivedAlpIds: string[];
  archivedProviderIds: string[];
  dismissedProviderIds: string[];
  skippedAlpIds: string[];
  skippedProviderIds: string[];
  failures: Array<{ id: string; error: unknown }>;
}

export type ManagedSubagentSnapshot = Pick<
  Agent,
  "id" | "status" | "parentAgentId" | "archivedAt" | "backgroundWork" | "waitingOn"
>;

export interface ArchiveFinishedManagedBatchItem {
  address: AgentAddress;
  onError: (error: unknown) => void;
}

export interface ArchiveFinishedProviderResult {
  archivedIds: string[];
  skippedIds: string[];
  dismissedIds: string[];
  failures: Array<{ id: string; error: unknown }>;
}

export interface ArchiveFinishedSubagentsDeps {
  parentAgentId: string;
  getManagedSubagent: (address: AgentAddress) => ManagedSubagentSnapshot | undefined;
  archiveManagedSubagentsBatch: (items: readonly ArchiveFinishedManagedBatchItem[]) => void;
  whenManagedSubagentSettled: (address: AgentAddress) => Promise<void>;
  archiveProviderSubagents: (ids: readonly string[]) => Promise<ArchiveFinishedProviderResult>;
  reportError?: (error: unknown) => void;
}

export interface ArchiveFinishedSubagents {
  getState(): ArchiveFinishedState;
  setRows(rows: readonly SubagentRow[]): void;
  subscribe(listener: () => void): () => void;
  archiveFinished(): Promise<ArchiveFinishedOutcome>;
}

// A closed agent has no live runtime (finished, or released by idle cleanup), so it is
// finished for archiving purposes just like idle and error.
function isArchivableManagedStatus(status: ManagedSubagentSnapshot["status"]): boolean {
  return status === "idle" || status === "error" || status === "closed";
}

// Anything still listed as background work, and any agent it waits to hear from, keeps it live.
function hasNothingPending(agent: Pick<ManagedSubagentSnapshot, "backgroundWork" | "waitingOn">) {
  return (agent.backgroundWork?.count ?? 0) === 0 && (agent.waitingOn ?? 0) === 0;
}

export function isFinishedSubagent(row: SubagentRow): boolean {
  if (row.kind === "alp") return isArchivableManagedStatus(row.status) && hasNothingPending(row);
  return row.status === "completed" || row.status === "failed" || row.status === "canceled";
}

function canArchiveManagedSubagent(
  agent: ManagedSubagentSnapshot | undefined,
  parentAgentId: string,
): boolean {
  return Boolean(
    agent &&
    !agent.archivedAt &&
    agent.parentAgentId === parentAgentId &&
    hasNothingPending(agent) &&
    isArchivableManagedStatus(agent.status),
  );
}

function eligibleSignature(rows: readonly SubagentRow[]): string {
  return identitySignature(rowIdentities(rows));
}

function managedRowIdentity(address: AgentAddress): string {
  return `alp:${address.serverId}:${address.agentId}`;
}

function providerRowIdentity(id: string): string {
  return `provider:${id}`;
}

function rowIdentity(row: SubagentRow): string {
  return row.kind === "alp" ? managedRowIdentity(row.address) : providerRowIdentity(row.id);
}

function rowIdentities(rows: readonly SubagentRow[]): Set<string> {
  return new Set(rows.map(rowIdentity));
}

function identitySignature(ids: ReadonlySet<string>): string {
  return [...ids].sort().join("\0");
}

function emptyOutcome(): ArchiveFinishedOutcome {
  return {
    archivedAlpIds: [],
    archivedProviderIds: [],
    dismissedProviderIds: [],
    skippedAlpIds: [],
    skippedProviderIds: [],
    failures: [],
  };
}

export function createArchiveFinishedSubagents(
  initialRows: readonly SubagentRow[],
  deps: ArchiveFinishedSubagentsDeps,
): ArchiveFinishedSubagents {
  let eligibleRows = initialRows.filter(isFinishedSubagent);
  let signature = eligibleSignature(eligibleRows);
  let failedSignature: string | null = null;
  let state: ArchiveFinishedState = {
    eligibleCount: eligibleRows.length,
    status: { kind: "idle" },
  };
  const listeners = new Set<() => void>();

  const publish = () => {
    for (const listener of listeners) listener();
  };
  const setState = (next: ArchiveFinishedState) => {
    state = next;
    publish();
  };

  const setRows = (rows: readonly SubagentRow[]) => {
    const nextEligibleRows = rows.filter(isFinishedSubagent);
    const nextSignature = eligibleSignature(nextEligibleRows);
    const eligibilityChanged = signature !== nextSignature;
    eligibleRows = nextEligibleRows;
    signature = nextSignature;

    if (state.status.kind === "failed" && failedSignature !== signature) {
      failedSignature = null;
      setState({ eligibleCount: eligibleRows.length, status: { kind: "idle" } });
      return;
    }
    if (state.eligibleCount !== eligibleRows.length || eligibilityChanged) {
      setState({ ...state, eligibleCount: eligibleRows.length });
    }
  };

  const archiveFinished = () => {
    if (eligibleRows.length === 0) {
      return Promise.resolve(emptyOutcome());
    }

    const snapshot = eligibleRows;
    return runArchiveFinished(snapshot, deps).then(({ outcome, retryableFailureIds }) => {
      if (outcome.failures.length > 0) {
        deps.reportError?.(outcome.failures[0].error);
      }
      failedSignature =
        retryableFailureIds.size > 0 ? identitySignature(retryableFailureIds) : null;
      setState({
        eligibleCount: eligibleRows.length,
        status:
          retryableFailureIds.size > 0
            ? {
                kind: "failed",
                failedCount: retryableFailureIds.size,
                totalCount: retryableFailureIds.size,
              }
            : { kind: "idle" },
      });
      return outcome;
    });
  };

  return {
    getState: () => state,
    setRows,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    archiveFinished,
  };
}

async function runArchiveFinished(
  rows: readonly SubagentRow[],
  deps: ArchiveFinishedSubagentsDeps,
): Promise<{ outcome: ArchiveFinishedOutcome; retryableFailureIds: Set<string> }> {
  const providerIds = rows.filter((row) => row.kind === "provider").map((row) => row.id);
  const alpAddresses = rows.filter((row) => row.kind === "alp").map((row) => row.address);
  const outcome = emptyOutcome();
  const retryableFailureIds = new Set<string>();

  const eligibleAlpAddresses: AgentAddress[] = [];
  for (const address of alpAddresses) {
    if (canArchiveManagedSubagent(deps.getManagedSubagent(address), deps.parentAgentId)) {
      eligibleAlpAddresses.push(address);
    } else {
      outcome.skippedAlpIds.push(address.agentId);
    }
  }

  // Dispatch both Alp and provider batches synchronously in the same frame so all finished
  // rows clear optimistically together, then await settlement in parallel.
  const alpFailures = new Map<string, unknown>();
  if (eligibleAlpAddresses.length > 0) {
    deps.archiveManagedSubagentsBatch(
      eligibleAlpAddresses.map((address) => ({
        address,
        onError: (error) => {
          alpFailures.set(managedRowIdentity(address), error);
        },
      })),
    );
  }
  const providerPromise =
    providerIds.length > 0 ? deps.archiveProviderSubagents(providerIds) : null;
  const alpSettledPromise =
    eligibleAlpAddresses.length > 0
      ? Promise.all(eligibleAlpAddresses.map((address) => deps.whenManagedSubagentSettled(address)))
      : Promise.resolve([]);

  const [, providerResult] = await Promise.all([alpSettledPromise, providerPromise]);

  for (const address of eligibleAlpAddresses) {
    const identity = managedRowIdentity(address);
    if (alpFailures.has(identity)) {
      outcome.failures.push({ id: address.agentId, error: alpFailures.get(identity) });
      if (canArchiveManagedSubagent(deps.getManagedSubagent(address), deps.parentAgentId)) {
        retryableFailureIds.add(identity);
      }
    } else {
      outcome.archivedAlpIds.push(address.agentId);
    }
  }

  if (providerResult) {
    outcome.archivedProviderIds.push(...providerResult.archivedIds);
    outcome.skippedProviderIds.push(...providerResult.skippedIds);
    outcome.dismissedProviderIds.push(...providerResult.dismissedIds);
    for (const failure of providerResult.failures) {
      outcome.failures.push(failure);
      retryableFailureIds.add(providerRowIdentity(failure.id));
    }
  }

  return { outcome, retryableFailureIds };
}
