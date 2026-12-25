import os from "node:os";
import type { BotTask } from "@alp/protocol/bot-tasks";
import type { BotProfile } from "@alp/protocol/bots";

import { isBotAgentMetadata } from "../../bot-tool-policy.js";
import { isTooBroadForProject, resolveLocalPath } from "../../bot-autonomy/scope.js";
import type { BotTaskService } from "./service.js";
import { BotTaskError } from "./store.js";

const PARENT_AGENT_LABEL = "paseo.parent-agent-id";

/**
 * The most tasks one Main may have open (queued, running or waiting for the user) at once, over
 * every Bot. A Main that loops cannot flood a Bot's queue; the user's own tasks are not counted.
 */
export const MAX_OPEN_TASKS_PER_MAIN = 10;

/** What the daemon knows about the agent that asks. Never read from a tool parameter. */
export interface DelegationCaller {
  metadata?: Record<string, unknown> | undefined;
  labels?: Record<string, string> | undefined;
  /** The root of the project the agent works in, or null when it is in no project. */
  projectRoot: string | null;
}

export interface BotDelegationDependencies {
  service: BotTaskService;
  bots: { list(): Promise<BotProfile[]> };
  /** The agent with this id, or null when there is none. */
  callerOf(agentId: string): Promise<DelegationCaller | null>;
}

/** The Bots that look after a project, for a Main that works in it. */
export interface ProjectBot {
  id: string;
  name: string | null;
  specialty: string;
}

/** A task as its Main sees it: no replies, since the user answers in the Bot's chat. */
export interface GivenTask {
  id: string;
  botId: string;
  number: number;
  title: string;
  status: BotTask["status"];
  /** What the Bot asked the user, while the task waits for them. */
  question: string | null;
  waitingReason: string | null;
  /** Why the Bot's queue cannot move while this task waits in it (`queues[].blocked`), else null. */
  blocked: string | null;
}

/** A Main is a top-level agent that is not a Bot: no Bot, no worker of one, no subagent. */
export function isMainAgent(agent: {
  metadata?: Record<string, unknown> | undefined;
  labels?: Record<string, string> | undefined;
}): boolean {
  return !isBotAgentMetadata(agent.metadata) && !agent.labels?.[PARENT_AGENT_LABEL];
}

/**
 * Whether the Bot looks after the project at `realRoot`. A project that cannot be resolved is
 * skipped, and so is a root, the home directory or a parent of it: creation refuses those, but an
 * older daemon saved them, and `bots.json` is left as the user has it.
 */
export async function looksAfter(bot: BotProfile, realRoot: string): Promise<boolean> {
  let home: string | null = null;
  for (const project of bot.projects) {
    const real = await resolveLocalPath(project).catch(() => null);
    if (real !== realRoot) continue;
    home ??= await resolveLocalPath(os.homedir()).catch(() => os.homedir());
    if (!isTooBroadForProject(real, home)) return true;
  }
  return false;
}

/**
 * What a Main may do with Bot tasks: see the Bots of its project, give them tasks, see what it
 * gave and cancel it. The daemon decides who the Main is and which project it is in; the tools and
 * `alp bot task` only pass the agent's id. A task a Main gives is the Main's request, never the
 * user's approval ([docs/bot-tasks.md]).
 */
export class BotDelegation {
  constructor(private readonly deps: BotDelegationDependencies) {}

  private async requireMain(agentId: string): Promise<DelegationCaller> {
    const caller = await this.deps.callerOf(agentId);
    if (!caller || !isMainAgent(caller)) {
      throw new BotTaskError(
        "Only a Main (a top-level agent that is not a Bot) can give tasks to a Bot. A Bot, a worker and a subagent cannot.",
      );
    }
    return caller;
  }

  private async botsOf(caller: DelegationCaller): Promise<BotProfile[]> {
    if (caller.projectRoot === null) return [];
    const root = await resolveLocalPath(caller.projectRoot);
    const bots = await this.deps.bots.list();
    const matches: BotProfile[] = [];
    for (const bot of bots) {
      if (await looksAfter(bot, root)) matches.push(bot);
    }
    return matches;
  }

  /** The Bots that look after the Main's project. */
  async botsFor(agentId: string): Promise<ProjectBot[]> {
    const caller = await this.requireMain(agentId);
    return (await this.botsOf(caller)).map(({ id, name, specialty }) => ({ id, name, specialty }));
  }

  /** Gives a task to a Bot of the Main's project. Returns at once; the result comes back later. */
  async give(
    agentId: string,
    input: { botId: string; title: string; description?: string },
  ): Promise<BotTask> {
    const caller = await this.requireMain(agentId);
    const bots = await this.botsOf(caller);
    if (!bots.some((bot) => bot.id === input.botId)) {
      throw new BotTaskError(
        `Bot "${input.botId}" does not look after this project. Use list_project_bots to see the Bots that do.`,
      );
    }
    return this.deps.service.create(
      { ...input, createdBy: { kind: "agent", agentId } },
      { maxOpenForAgent: MAX_OPEN_TASKS_PER_MAIN },
    );
  }

  /** The tasks this Main gave that are not finished. Another Main's tasks are never listed. */
  async given(agentId: string): Promise<GivenTask[]> {
    await this.requireMain(agentId);
    const tasks = await this.deps.service.store.listGivenBy(agentId);
    const open = tasks.filter(
      (task) =>
        task.status === "queued" || task.status === "running" || task.status === "waiting_user",
    );
    const blocked = new Map<string, string | null>();
    for (const task of open) {
      if (task.status === "queued" && !blocked.has(task.botId)) {
        blocked.set(task.botId, await this.deps.service.blockedOf(task.botId));
      }
    }
    return open.map((task) => ({
      id: task.id,
      botId: task.botId,
      number: task.number,
      title: task.title,
      status: task.status,
      question: task.question,
      waitingReason: task.waitingReason ?? null,
      blocked: task.status === "queued" ? (blocked.get(task.botId) ?? null) : null,
    }));
  }

  /** Cancels a task this Main gave. A task of the user or of another Main is refused. */
  async cancel(agentId: string, taskId: string): Promise<BotTask> {
    await this.requireMain(agentId);
    return this.deps.service.cancel(taskId, { kind: "creator", agentId });
  }
}
