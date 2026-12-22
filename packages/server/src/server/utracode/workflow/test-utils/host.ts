import { randomUUID } from "node:crypto";
import type {
  AgentLineage,
  ChildRequest,
  ChildState,
  TurnOutcome,
  WorkflowHost,
  WorkflowNotice,
} from "../host.js";
import type { ListedModel } from "../model-resolver.js";

export const WORKER_MODELS: Record<string, ListedModel[]> = {
  codex: [
    { id: "gpt-6.2-sol", thinkingOptionIds: ["low", "medium", "high"] },
    { id: "gpt-6.2-astra", thinkingOptionIds: ["medium", "high"] },
    { id: "gpt-6.3-astra", thinkingOptionIds: ["medium", "high"] },
  ],
  claude: [
    { id: "claude-sonnet-5-6", thinkingOptionIds: ["low", "medium", "high"] },
    { id: "claude-sonnet-5-5", legacy: true, thinkingOptionIds: ["low", "medium", "high"] },
    { id: "claude-opus-5-5", thinkingOptionIds: ["high"] },
    { id: "claude-haiku-5-5", thinkingOptionIds: ["low"] },
  ],
};

export interface FakeChild {
  id: string;
  request: ChildRequest;
  waits: number;
  states: number;
  followUps: { afterTurn: number; text: string }[];
  archives: number;
}

export interface FakeHostOptions {
  turn?: (child: FakeChild) => TurnOutcome | Promise<TurnOutcome>;
  state?: (child: FakeChild) => Partial<ChildState> | undefined;
  archive?: (child: FakeChild) => Promise<void> | void;
  models?: Record<string, ListedModel[]>;
  available?: ReadonlySet<string> | undefined;
  lineage?: (agentId: string) => AgentLineage | undefined;
}

/** A host with scripted agents, for runner tests. */
export function createFakeHost(options: FakeHostOptions = {}) {
  const children: FakeChild[] = [];
  const notices: WorkflowNotice[] = [];
  const noticed = Promise.withResolvers<void>();
  let active = 0;
  let maxActive = 0;
  const byId = (id: string) => {
    const child = children.find((entry) => entry.id === id);
    if (!child) throw new Error(`Unknown child ${id}`);
    return child;
  };
  const host: WorkflowHost = {
    async createChild(request) {
      const child: FakeChild = {
        id: randomUUID(),
        request,
        waits: 0,
        states: 0,
        followUps: [],
        archives: 0,
      };
      children.push(child);
      maxActive = Math.max(maxActive, ++active);
      return { id: child.id };
    },
    async awaitTurn(id) {
      const child = byId(id);
      child.waits++;
      return (await options.turn?.(child)) ?? { status: "idle", lastMessage: child.request.prompt };
    },
    async childState(id) {
      const child = byId(id);
      child.states++;
      return {
        archived: false,
        closed: false,
        pendingPermissions: [],
        ...options.state?.(child),
      };
    },
    async sendFollowUp(id, text) {
      const child = byId(id);
      child.followUps.push({ afterTurn: child.waits, text });
    },
    async archive(id) {
      const child = byId(id);
      await options.archive?.(child);
      child.archives++;
      active--;
    },
    async notify(notice) {
      notices.push(notice);
      noticed.resolve();
    },
    async lineage(agentId) {
      return options.lineage?.(agentId);
    },
    agentsOfRun(runId) {
      return children
        .filter((child) => child.request.labels["paseo.utracode.run"] === runId)
        .map((child) => child.id);
    },
    async listModels(provider) {
      return (options.models ?? WORKER_MODELS)[provider] ?? [];
    },
    async availableProviders() {
      return "available" in options ? options.available : new Set(Object.keys(WORKER_MODELS));
    },
  };
  return { host, children, notices, noticed: noticed.promise, maxActive: () => maxActive };
}
