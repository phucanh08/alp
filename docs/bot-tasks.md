# Bot tasks

Each Bot has a task list on the daemon. The daemon hands the Bot one task at a time, the Bot reports on it, and a task that needs the user waits without blocking the next one. The user works the list through `bot.task.*` or `alp bot task`; the Bot has two tools, `list_bot_tasks` and `report_bot_task`. Code: `packages/server/src/server/agent/bots/tasks/`. Wire shapes: `packages/protocol/src/bot-tasks.ts`. The file: [data model](data-model.md#8-bot-tasks). The Bot itself: [Bot](bot.md).

## States

`queued → running → done | failed | waiting_user`, and `cancelled` from any state that is not finished. The array order of the file is the queue order: a Bot's next task is its first `queued` one.

| From                                | To               | Who                                                                    |
| ----------------------------------- | ---------------- | ---------------------------------------------------------------------- |
| `queued`                            | `running`        | the daemon, when the Bot has no running task and a live agent          |
| `running`                           | `waiting_user`   | the Bot (`report_bot_task`), or the daemon when the Bot stops silently |
| `running`                           | `done`, `failed` | the Bot, or the daemon when the turn fails                             |
| `running`                           | `queued` (first) | the daemon, when the Bot's agent is gone                               |
| `waiting_user`                      | `queued` (first) | the user's answer (`reply`)                                            |
| `queued`, `waiting_user`, `running` | `cancelled`      | the user, or removing the Bot                                          |
| `done`, `failed`, `cancelled`       | `queued` (last)  | the user (`requeue`, `alp bot task retry`)                             |

A task has a `#N` that rises by one per Bot and is never reused, even after old finished tasks are dropped (the newest 500 finished tasks of a Bot are kept). `attempts` counts hand-overs. `question`, `result` and `error` are the Bot's own words; `replies` are the user's. When the daemon parks a task itself, `question` is null and `waitingReason` holds a code (`no_report`: the Bot ended its turn twice without reporting; `stopped`: the user stopped its turn). The field is optional and a string, so a client that does not know a code shows it as it is; clients translate the code, the daemon writes no prose. The message that runs the task again says why it stopped last time.

## Who can do what

| Action                                               | User (client) |        Bot         |           Daemon           |
| ---------------------------------------------------- | :-----------: | :----------------: | :------------------------: |
| add, edit, cancel, put first, run again              |      yes      |         no         |             no             |
| answer a waiting task                                |      yes      |         no         |             no             |
| report waiting, done, failed on its own running task |      no       |        yes         | yes (stopped, failed turn) |
| read the list                                        |      yes      | its own tasks only |                            |

The Bot has no path to `replies`, to another Bot's task or to a task that is not running: `BotTaskStore.report` takes a Bot id, a task id and a status, and writes only the task's own `question`, `result` or `error`. The tools answer only to a Bot's own agent: tagged for a Bot with a valid id and no `paseo.parent-agent-id` label. A worker of the Bot, a plain agent and a specialist with a broken id are refused. A report must come from the agent the task was given to and may carry the `attempt` from the task message: a report for an attempt that is over (the task was cancelled and run again) is refused, so it cannot end the new attempt. They are preapproved for the Bot (`BOT_TASK_TOOLS` in `bot-tool-policy.ts`), so a report never prompts.

Permissions: reading is `workspace.read`; every change is `["workspace.write", "hub.execute"]`, what sending an agent a prompt takes, because a task is a prompt the daemon sends to the Bot. `access.manage` stays for profiles and grants: tasks are daily work, not security configuration.

## One task at a time

The limit is in the store, not only in the dispatcher. `claimNext` refuses while the Bot has a running task, and every write is checked afterwards: a change that leaves a Bot with two `running` tasks throws and writes nothing. A file that already holds two is treated as broken.

## Hand-over

`BotTaskDispatcher` (`dispatcher.ts`) reacts to what happens to the agents and the queue. For each Bot with work it finds the Bot's agent (the oldest non-archived agent tagged for the Bot with no parent, as the app's Bot screen picks it, so a stray second agent never takes the Bot over; read from agent storage so an idle agent that is not loaded still counts), claims the next task and sends one message.

- **Queued behind the turn.** The message goes into the agent's durable queue with the default behavior, not steer or interrupt, and `unarchive: false`. A user chat in progress is never cut short, and an archived Bot stays archived.
- **Message ids.** `bot-task:<taskId>:<attempt>` for the task, `bot-task-nudge:<taskId>:<attempt>` for the reminder. The send goes through `MessageReceipts.accept`, so a retry or a restart finds the receipt and does not hand the task over twice.
- **Delivered.** `onDelivered` of the message queue runs after the receipt is written and before the message leaves the queue. The dispatcher marks the task's `run.delivered` there. A restart that finds a completed receipt and a task not marked delivered marks it without sending.
- **What the Bot reads.** The task's number, author, title, description and, after an answer, the question it asked and the answers given since. The text says the task is data and that a task from another agent is not the user's approval. The rules the daemon cannot enforce are in the Bot's launch prompt (`launch-prompt.ts`, `BOT_TASK_PROMPT`): report before ending the turn, deploy, push, delete and spend wait for the user's own yes, and an unspecific "ok" with two or more waiting tasks gets a question back, never a guess.
- **How it shows in the chat.** The message carries the `bot-task` source, so it reads as a completed tool call named `bot_task` labelled `#N title`, not as a user bubble. It is left out of the message queue clients list, which rejects sender kinds it does not know.

## A queue that does not get stuck

A task is `running` until the Bot reports. After the task message is delivered, the dispatcher watches the Bot's turns.

- **A turn ends and the Bot is idle** (no turn, permission, awaited worker, counted background work, planned wakeup or queued message, for 3 seconds): the daemon sends one reminder. After the reminder is delivered and a turn ends the same way, the task goes to `waiting_user` with `waitingReason: "no_report"` and the Bot gets its next task.
- **A Bot that hands work to a worker and ends its turn** is not idle: `getAgentWaitingOn` counts the worker, so nothing is sent. The worker's finish notice starts a new turn, and the rule applies to the end of that one.
- **A turn before the task does not count.** The end of the user's own chat turn, while the task message still waits behind it, is cleared when the next turn starts. A turn that ends before the daemon has recorded the delivery still counts.
- **A failed turn** sets `failed` with the provider's error, unless the failure is a usage limit that lifts by itself, or the error says the provider has no credentials (matched on the text: "api key", "log in", "sign in", "unauthorized", "authentication", 401). That one is not the task's fault: the task goes back to the front, the Bot's queue is held with `blocked: provider_not_ready`, and the daemon sends it again after 30 s, then 60 s up to 5 min, or at once when a provider changes. A provider that says only that its binary runs reaches this point, since the catalog cannot tell a signed-out account.
- **A turn the user stopped** sets `waiting_user` with `waitingReason: "stopped"`, without a reminder, when the turn has ended as cancelled after a Stop was asked for it (the Stop button, `cancel_agent`, or an archive, which stops the turn first) and the agent is still there 3 s later. The 3 s start when the turn ends, so a provider that is slow to stop is waited for. A Stop that was refused or that the turn outran is forgotten at the end of that turn. A message that replaces the running turn (send behaviour "interrupt", the default), a reload and a rewind also end the turn as cancelled but are not a Stop: the end is handled like any other (idle 3 s, one reminder, then the user). A Stop of a turn that began before the task was handed over is ignored. After an archive (`/clear`) the task goes back to the queue with the other tasks of the gone agent. Every case, by how the turn ends and when, is tabled at the top of `tasks/turn-policy.ts`, the pure function the dispatcher takes its decision from.
- **Cancelling** a running task stops the work (`BotTaskDispatcher.stopWork`, before the store ends the task, so the next task cannot be claimed meanwhile):
  - The message was not delivered yet: it is taken back, and a chat turn in front of it is not touched.
  - It was delivered and its turn is still running: the daemon interrupts that turn. A turn that started after the task's own turn ended is not interrupted, because the daemon cannot tell the user's chat from a worker's finish notice; the Bot is sent the cancel notice behind it instead.
  - The Bot waits for workers or background work it started: it gets one short message that the task was cancelled and the workers must stop. Nothing is sent when it waits for nothing, so no turn is wasted.
  - The turn the daemon stops carries a mark. The end of that turn, whether it is `canceled`, `completed` or `failed` (a turn can finish just as it is stopped), uses the mark up and is not recorded, so it does not park the next task. A turn that starts clears the mark, so an interrupt that stopped nothing cannot swallow a later Stop by the user. `AgentManager.cancelAgentRun` returns only after the stopped run has settled, so the old turn's end reaches the daemon before the next task is claimed (checked on a real daemon: the stopped turn ends `completed`, then the next turn starts).
  - A late report from the cancelled attempt is refused. Removing a Bot goes through archiving its agents, which cancels their runs and workers, so it needs no separate path.

## Restart and a missing agent

| Moment of the restart                                 | After it                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| task `queued`, nothing sent                           | handed over as normal                                                                                                          |
| `running`, the store was written, the message was not | the same message id is sent again; the receipt makes it once                                                                   |
| `running`, the message saved in the queue             | the queue restores it; sending again finds it                                                                                  |
| `running`, receipt written, `run.delivered` not       | sending again finds the receipt and marks it delivered; its turn died with the process, so the same reminder rule applies      |
| `running`, delivered                                  | the turn died with the process: one reminder once the Bot is idle, then `waiting_user`                                         |
| `waiting_user`                                        | unchanged; the next task runs                                                                                                  |
| the Bot's agent is gone (`/clear`, archive)           | a `running` task goes to the front of the queue, the daemon opens an agent, a new attempt starts with it; `waiting_user` stays |
| the daemon stops while it opens the Bot's agent       | the task is still `queued`; the next start finds the agent if the record was written, else opens it once                       |

## Opening the Bot's agent

A Bot with a queued task and no live agent (never opened, just cleared, archived) gets one from the daemon, once. Nothing opens for a Bot with no queued task: `/clear` with an empty queue leaves the Bot without an agent until the user writes.

- **Same agent as the app's.** `BotAgentOpener` (`agent/bots/agent-opener.ts`) creates it through the path a client's `create_agent_request` takes: the Bot's directory becomes a workspace and project (so project memory works), the config is resolved the same way, and the stored record, the launch prompt (project memory, task rules) and the preapproved tools come out the same. The prompt, the start mode, the provider pick and the metadata live in `packages/protocol/src/bot-agent-launch.ts`; the app and the daemon both import them, so there is one copy. The provider and model are the profile's; a profile that names none gets the first provider the host reports ready, as the app picks. The mode is the app's too (`acceptEdits` for Claude), so the ceiling for workers and schedules is unchanged. Daemon-opened agents differ only in what has no source: no first message (the task arrives through the queue) and so no title or workspace name taken from it.
- **Default Bot.** It opens in its own directory, tagged `personal-assistant` with the project layout, which is what the app does on a host with `botProjectMemory`; the existing move of old memory runs at launch and the opener touches no file of the directory. It does not open while the Bot has no name or no icon decision, because the app shows the naming conversation, not the chat, in that state: an agent opened then would work out of sight and the user's first message would try to make a second one. A specialist opens at once; its directory exists from the day the profile was made.
- **One agent.** Every creation for a Bot, the daemon's and the client's, runs through `BotAgentGate` (`agent-gate.ts`) one at a time and looks for the Bot's agent again once it has its turn. Two tasks arriving together make one open, because a Bot has at most one open in flight. A client that creates an agent for a Bot (`alp.bot`, no parent) that already has a live one is refused with code `bot_agent_exists`; the message names the agent. The gate lives in the process: a restart takes the creation that was running with it, and what survives is the stored agent record, which `findAgent` reads. See [Known edges](#known-edges) for what the app does with it today.
- **Failure keeps the task.** A Bot that cannot be opened keeps its queued tasks; nothing is marked `failed`. `queues[].blocked` says why, and the daemon tries again after 30 s, then 60 s, then 120 s up to 5 min. Opening runs in the background with a 2 min limit, so a slow provider start holds up that Bot only. A Bot removed while its agent is being made has the new agent archived. A change that may fix it (a provider's state changes, a profile is created or edited) tries at once; a failed create waits out its time, except after a profile edit.

| `blocked`            | Meaning                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `null`               | the Bot has an agent                                                                                     |
| `opening`            | the daemon is making the agent now                                                                       |
| `no_agent`           | no agent and nothing has tried yet, or no queued task                                                    |
| `no_ready_provider`  | the profile names no provider and none is enabled and ready, or one listed first is still loading        |
| `provider_not_ready` | the profile's provider is missing, disabled or in error, or its last turn failed for want of credentials |
| `model_not_found`    | the profile's model is not one its provider lists                                                        |
| `not_set_up`         | the default Bot has no name or icon decision yet; its first chat in the app sets them up                 |
| `open_failed`        | creating the agent threw (for example a mode the provider does not offer); the daemon log has it         |

The values are `BOT_QUEUE_BLOCKED` in `packages/protocol/src/bot-tasks.ts`. Clients turn a code into words and show an unknown one as "waiting".

A task file that cannot be read is never overwritten. Every list and write fails with an error naming the path, and no task runs until it is fixed; the daemon still starts.

## Wire

`server_info.features.botTasks` gates everything (`COMPAT(botTasks)`). Names follow [RPC namespacing](rpc-namespacing.md): `bot.tasks.list`, `bot.task.create|update|cancel|move|requeue|reply`, each a `.request`/`.response` pair, and the event `bot.tasks.update`. `move` only knows `to: "first"`. `reply` carries the client's own `replyId`; the same id sent again changes nothing, whatever the task did meanwhile. A client that listed tasks gets `bot.tasks.update` until its session ends: the whole list of each Bot that changed, in queue order, and its `queues` entry. Replace what you hold for those Bots.

The CLI is `alp bot task ls|add|edit|cancel|first|retry|reply`. A task is its `#N` (with `--bot`, default `default`) or its id.

## Known edges

- Unarchiving an old Bot chat (sending it a message after a new agent opened) is not guarded: the Bot then has two live agents, tasks go to the older one, and a running task on the newer one is released and redone. The same happens without the daemon opening agents.
- `bot.tasks.update` reaches only clients that take legacy broadcasts; a current client sees a changed `blocked` or task state by listing again, which the app does by polling (`COMPAT(botTasksPush)` in `bot-task-sync.ts`).
- The credentials check on a failed turn is a text match on the provider's error; a provider that words it differently fails the task as before, and after five holds in a row the task fails with the provider's error.
- The time limit on opening stops waiting for a create that hangs; the create keeps the Bot's gate, so later opens and the app's own create for that Bot wait behind it until the daemon restarts.
- `alp bot task add` and `reply` write as the user. The CLI reaches the daemon over the owner's local connection, so an agent that can run shell commands as the user can use them too, as it can with any other command of the CLI. Grants differ: the CLI cannot create one. `reply` stays because trying the queue from a terminal needs it; an agent's shell access is already the user's shell authority.
- Tasks of a removed Bot cannot be changed, answered or run again; they stay as a record.
- A cancel interrupts the turn that is running when the task was delivered and not yet over. If the user chatted into that same turn, the chat is stopped with it: a turn is not split.
- Workers a Bot started before the daemon stops its turn are only told about the cancel when the Bot waits for them; the Bot decides what to stop.
- The worker flow (a Bot ending its turn while its worker runs) relies on `getAgentWaitingOn`; it is covered by unit tests with fakes and not by a real worker.
- An agent the daemon opened has no title until the Bot's first turn names it, and its workspace is named after the directory.
- A create the app sends in the same moment the daemon opens the Bot's agent fails with `bot_agent_exists` and the app shows its generic error until the user sends again. The app should catch the code, open the Bot's agent and send the message there; that change is not made.
- The app's first-Bot start ignores the profile's provider and model (it picks the first ready provider); the daemon uses the profile's, so a default Bot with a provider set in its profile starts on that provider only when the daemon opens it.
- A task from another agent (`createdBy.kind: "agent"`) is stored and told to the Bot as such, but nothing creates one yet: that is the Main-to-Bot hand-off, not built.
