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
- **A failed turn** sets `failed` with the provider's error, unless the failure is a usage limit that lifts by itself.
- **A turn the user stopped** sets `waiting_user` with `waitingReason: "stopped"`, without a reminder.
- **Cancelling** a running task stops the work (`BotTaskDispatcher.stopWork`, before the store ends the task, so the next task cannot be claimed meanwhile):
  - The message was not delivered yet: it is taken back, and a chat turn in front of it is not touched.
  - It was delivered and its turn is still running: the daemon interrupts that turn. A turn that started after the task's own turn ended is the user's chat and is left alone.
  - The Bot waits for workers or background work it started: it gets one short message that the task was cancelled and the workers must stop. Nothing is sent when it waits for nothing, so no turn is wasted.
  - The `canceled` end of the turn the daemon stopped is not recorded, so it does not park the next task. A Stop by the user later still does.
  - A late report from the cancelled attempt is refused. Removing a Bot goes through archiving its agents, which cancels their runs and workers, so it needs no separate path.

## Restart and a missing agent

| Moment of the restart                                 | After it                                                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| task `queued`, nothing sent                           | handed over as normal                                                                                           |
| `running`, the store was written, the message was not | the same message id is sent again; the receipt makes it once                                                    |
| `running`, the message saved in the queue             | the queue restores it; sending again finds it                                                                   |
| `running`, delivered                                  | the turn died with the process: one reminder once the Bot is idle, then `waiting_user`                          |
| `waiting_user`                                        | unchanged; the next task runs                                                                                   |
| the Bot's agent is gone (`/clear`, archive)           | a `running` task goes to the front of the queue, a new attempt starts with the next agent; `waiting_user` stays |

A Bot with no live agent keeps its queued tasks. `bot.tasks.list.response` and `bot.tasks.update` carry `queues[].blocked: "no_agent"` for it. Opening the Bot's agent is not done here: the place for it is the `agentId === null` branch of `BotTaskDispatcher.reconcileBot`.

A task file that cannot be read is never overwritten. Every list and write fails with an error naming the path, and no task runs until it is fixed; the daemon still starts.

## Wire

`server_info.features.botTasks` gates everything (`COMPAT(botTasks)`). Names follow [RPC namespacing](rpc-namespacing.md): `bot.tasks.list`, `bot.task.create|update|cancel|move|requeue|reply`, each a `.request`/`.response` pair, and the event `bot.tasks.update`. `move` only knows `to: "first"`. `reply` carries the client's own `replyId`; the same id sent again changes nothing, whatever the task did meanwhile. A client that listed tasks gets `bot.tasks.update` until its session ends: the whole list of each Bot that changed, in queue order, and its `queues` entry. Replace what you hold for those Bots.

The CLI is `alp bot task ls|add|edit|cancel|first|retry|reply`. A task is its `#N` (with `--bot`, default `default`) or its id.

## In the app

Code: `packages/app/src/bot/` (`bot-task-view.ts`, `bot-task-sync.ts`, `use-bot-tasks.ts`, `bot-reply.ts`), `stores/bot-task-store.ts`, `components/bot/tasks/`. Everything is behind `features.botTasks`: a host without it keeps the lists above the chat and no column.

- **One cache per host.** `stores/bot-task-store.ts` holds every Bot's tasks and queue state, never persisted. `acquireBotTaskSync` is reference-counted, so the Bot screen and the sidebar share one subscription and one list read. The list is read again each time the connection comes back, because a session that ends stops its updates.
- **Groups.** `groupBotTasks`: "Cần anh" (`waiting_user` and `failed`), "Đang làm", "Hàng chờ", "Đã xong" (`done` and `cancelled`, newest first). The sidebar count is `countTasksNeedingUser`, the same rule as the first group. The first queued task that has a reply is "Kế tiếp".
- **Layout.** The column sits beside the chat when the Bot's own area is at least 760 wide and the form factor is not compact; below that the same content opens in a sheet from a header button that carries the count. The open state is kept (`stores/bot-tasks-column-store.ts`). It is not the workspace `ExplorerFrame`.
- **`waitingReason`.** The app translates the code (`describeTaskNote`, `reasons` in `bot-tasks-copy.ts`); a code it does not know reads as a plain wait, never as the code. A Bot that asked has no code and its question shows in the chat and the detail.
- **Answering one task.** Picking a waiting row puts a chip above the Bot's message box (`EmbeddedComposer.reply`); the next send goes to `bot.task.reply` with a `replyId` of its own and is not a chat message. `createReplySender` makes a double tap one request and reuses the id when the same text is retried after a failure, so an answer the daemon did save is not saved twice. The pick lives in the Bot screen's frame: another Bot never inherits it, and it falls away when the task stops waiting. A failed send keeps the text and the chip, and the chip stays even if the task stops waiting meanwhile (`use-bot-reply.tsx`; losing the chat for a moment, as when the host drops, only hides it): a retry then finishes if the daemon had saved the answer (its `replyId` is on the task) and otherwise says the task no longer waits, so it never turns into a chat message. Picking another task while an answer is out is ignored. With no agent there is no chat, so the row opens its detail.
- **Push.** The daemon sends `bot.tasks.update` as an unsolicited message, and a modern session does not deliver those (`SessionDelivery.permits`, `applicationJsonRejected` in the metrics), so the push never reaches the app. `startSync` reads the list every 3 seconds as a stopgap, tagged `COMPAT(botTasksPush)`. The fix is on the daemon: send it as a subscribed event.

## Known edges

- `alp bot task add` and `reply` write as the user. The CLI reaches the daemon over the owner's local connection, so an agent that can run shell commands as the user can use them too, as it can with any other command of the CLI. Grants differ: the CLI cannot create one. `reply` stays because trying the queue from a terminal needs it; an agent's shell access is already the user's shell authority.
- Tasks of a removed Bot cannot be changed, answered or run again; they stay as a record.
- A cancel interrupts the turn that is running when the task was delivered and not yet over. If the user chatted into that same turn, the chat is stopped with it: a turn is not split.
- Workers a Bot started before the daemon stops its turn are only told about the cancel when the Bot waits for them; the Bot decides what to stop.
- The worker flow (a Bot ending its turn while its worker runs) relies on `getAgentWaitingOn`; it is covered by unit tests with fakes and not by a real worker.
- A task from another agent (`createdBy.kind: "agent"`) is stored and told to the Bot as such, but nothing creates one yet: that is the Main-to-Bot hand-off, not built.
