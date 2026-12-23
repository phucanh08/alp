# Bot tasks

Each Bot has a task list on the daemon. The daemon hands the Bot one task at a time, the Bot reports on it, and a task that needs the user waits without blocking the next one. The user works the list through `bot.task.*` or `alp bot task`; the Bot has two tools, `list_bot_tasks` and `report_bot_task`; a Main has four to give a Bot work and hear back ([below](#a-main-gives-a-bot-a-task)). Code: `packages/server/src/server/agent/bots/tasks/`. Wire shapes: `packages/protocol/src/bot-tasks.ts`. The file: [data model](data-model.md#8-bot-tasks). The Bot itself: [Bot](bot.md).

## States

`queued → running → done | failed | waiting_user`, and `cancelled` from any state that is not finished. The array order of the file is the queue order: a Bot's next task is its first `queued` one.

| From                                | To               | Who                                                                                                                      |
| ----------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `queued`                            | `running`        | the daemon, when the Bot has no running task and a live agent                                                            |
| `running`                           | `waiting_user`   | the Bot (`report_bot_task`), or the daemon when the Bot stops silently                                                   |
| `running`                           | `done`, `failed` | the Bot, or the daemon when the turn fails                                                                               |
| `running`                           | `queued` (first) | the daemon: the Bot's agent is gone, the Bot is signed out, or a message started no turn for a minute and was taken back |
| `waiting_user`                      | `queued` (first) | the user's answer (`reply`)                                                                                              |
| `queued`, `waiting_user`, `running` | `cancelled`      | the user, the Main that gave it, or removing the Bot                                                                     |
| `done`, `failed`, `cancelled`       | `queued` (last)  | the user (`requeue`, `alp bot task retry`)                                                                               |

A task has a `#N` that rises by one per Bot and is never reused, even after old finished tasks are dropped (the newest 500 finished tasks of a Bot are kept). `attempts` counts hand-overs. `question`, `result` and `error` are the Bot's own words; `replies` are the user's. When the daemon parks a task itself, `question` is null and `waitingReason` holds a code (`no_report`: the Bot ended its turn twice without reporting; `stopped`: the user stopped its turn). The field is optional and a string, so a client that does not know a code shows it as it is; clients translate the code, the daemon writes no prose. The message that runs the task again says why it stopped last time.

## Who can do what

| Action                                               | User (client)  |        Bot         |           Daemon           |
| ---------------------------------------------------- | :------------: | :----------------: | :------------------------: |
| add, edit, cancel, put first, run again              |      yes       |         no         |             no             |
| answer a waiting task                                |      yes       |         no         |             no             |
| report waiting, done, failed on its own running task |       no       |        yes         | yes (stopped, failed turn) |
| read the list                                        |      yes       | its own tasks only |                            |
| add a task as itself, cancel one it added            | a Main (below) |         no         |             no             |

The Bot has no path to `replies`, to another Bot's task or to a task that is not running: `BotTaskStore.report` takes a Bot id, a task id and a status, and writes only the task's own `question`, `result` or `error`. The tools answer only to a Bot's own agent: tagged for a Bot with a valid id and no `paseo.parent-agent-id` label. A worker of the Bot, a plain agent and a specialist with a broken id are refused. A report must come from the agent the task was given to and may carry the `attempt` from the task message: a report for an attempt that is over (the task was cancelled and run again) is refused, so it cannot end the new attempt. They are preapproved for the Bot (`BOT_TASK_TOOLS` in `bot-tool-policy.ts`), so a report never prompts.

Permissions: reading is `workspace.read`; every change is `["workspace.write", "hub.execute"]`, what sending an agent a prompt takes, because a task is a prompt the daemon sends to the Bot. `access.manage` stays for profiles and grants: tasks are daily work, not security configuration.

## One task at a time

The limit is in the store, not only in the dispatcher. `claimNext` refuses while the Bot has a running task, and every write is checked afterwards: a change that leaves a Bot with two `running` tasks throws and writes nothing. A file that already holds two is treated as broken.

## Hand-over

`BotTaskDispatcher` (`dispatcher.ts`) reacts to the agents and the queue. For each Bot with work it finds the Bot's agent (the oldest non-archived agent tagged for the Bot with no parent, as the app's Bot screen picks it, so a stray second agent never takes the Bot over; read from agent storage so an idle agent that is not loaded still counts), claims the next task and sends one message.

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
- **A message that starts no turn** (the agent's queue is held by a Stop) and leaves the agent idle for a minute is taken back, and the task goes to the front and is handed over again. Time with a turn running does not count, and a message the provider already admitted is never taken back, so the task does not run twice.
- **A failed turn** sets `failed` with the provider's error, unless the failure is a usage limit that lifts by itself, or the error says the provider has no credentials (matched on the text: "api key", "log in", "sign in", "unauthorized", "authentication", 401). That one is not the task's fault: the task goes back to the front, the Bot's queue is held with `blocked: provider_not_ready`, and the daemon sends it again after 30 s, then 60 s up to 5 min, or at once when a provider changes. A provider that says only that its binary runs reaches this point, since the catalog cannot tell a signed-out account.
- **A turn the user stopped** sets `waiting_user` with `waitingReason: "stopped"`, without a reminder, when the turn has ended as cancelled after a Stop was asked for it (the Stop button, `cancel_agent`, or an archive, which stops the turn first) and the agent is still there 3 s later. The 3 s start when the turn ends, so a provider that is slow to stop is waited for. A Stop that was refused or that the turn outran is forgotten at the end of that turn. A message that replaces the running turn (send behaviour "interrupt", the default), a reload and a rewind also end the turn as cancelled but are not a Stop: the end is handled like any other (idle 3 s, one reminder, then the user). A Stop of a turn that began before the task was handed over is ignored. After an archive (`/clear`) the task goes back to the queue with the other tasks of the gone agent. Every case, by how the turn ends and when, is tabled at the top of `tasks/turn-policy.ts`, the pure function the dispatcher takes its decision from.
- **Cancelling** a running task stops the work (`BotTaskDispatcher.stopWork`, before the store ends the task, so the next task cannot be claimed meanwhile):
  - The message was not delivered yet: it is taken back, and a chat turn in front of it is not touched.
  - It was delivered and its turn is still running: the daemon interrupts that turn. A turn that started after the task's own turn ended is not interrupted, because the daemon cannot tell the user's chat from a worker's finish notice; the Bot is sent the cancel notice behind it instead.
  - The Bot waits for workers or background work it started: it gets one short message that the task was cancelled and the workers must stop. Nothing is sent when it waits for nothing, so no turn is wasted.
  - The turn the daemon stops carries a mark. The end of that turn, whether it is `canceled`, `completed` or `failed` (a turn can finish at the moment it is stopped), uses the mark up and is not recorded, so it does not park the next task. A turn that starts clears the mark, so an interrupt that stopped nothing cannot swallow a later Stop by the user. `AgentManager.cancelAgentRun` returns only after the stopped run has settled, so the old turn's end reaches the daemon before the next task is claimed.
  - A late report from the cancelled attempt is refused. Removing a Bot goes through archiving its agents, which cancels their runs and workers, so it needs no separate path.

## A Main gives a Bot a task

A Main is a top-level agent that is not a Bot: no `alp.bot` metadata and no `paseo.parent-agent-id` label. The Bots that look after the Main's project are the Bots whose `projects` hold the project root of the Main's workspace (worktrees share their project's root, compared by real path). Code: `delegation.ts` (the rules), `delegation-tools.ts` (the tools), `delegation-wiring.ts` (who the caller is, the launch prompt).

| Tool                    | What it does                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_project_bots`     | `{}` → `{ bots: [{ id, name, specialty }] }`: the Bots of the Main's project                                                                                                                                                                                                                                                           |
| `give_bot_task`         | `{ botId, title, description? }` → `{ taskId, number, botId }`. Returns at once; the Main does not wait                                                                                                                                                                                                                                |
| `list_given_bot_tasks`  | `{}` → `{ tasks: [{ id, botId, number, title, status, question, waitingReason, blocked }] }`: this Main's unfinished tasks, with the question of a waiting one and, for a task still in the queue, why the Bot's queue cannot move (`blocked`, as in `queues[].blocked`; the Main can tell the user, nothing is sent to it on its own) |
| `cancel_given_bot_task` | `{ taskId }` → `{ taskId, status }`. A running task is stopped like the user's cancel                                                                                                                                                                                                                                                  |

The daemon decides every condition; the launch prompt only explains them.

- **The caller is never a parameter.** The tools read the agent the MCP call was issued for. `alp bot task add` and `cancel` from an agent send `callerAgentId` (the CLI's `ALP_AGENT_ID`); the daemon looks that agent up in agent storage. An archived or unknown agent has no work to give.
- **Who may give:** a Main, never a Bot, a specialist with a broken id, a worker or a subagent, or an agent a daemon execution (a Hub trigger) opened: its own tool policy binds it, so the Main preapproval does not widen it. **To whom:** only a Bot that looks after the Main's project. **What it sees and cancels:** only tasks it gave; a task of the user or of another Main is refused before anything is stopped. The Main never sees the user's replies.
- **A limit of 10 open tasks per Main** (`MAX_OPEN_TASKS_PER_MAIN`, queued, running or waiting, over every Bot), checked inside the store's write so two calls cannot pass it together. The user's own tasks do not count.
- **Preapproved.** The four tools are in the launch preapprovals of every agent that is not a Bot (`MAIN_BOT_TASK_TOOLS`); a worker holds the grant and the handlers refuse it. They are registered for every agent from launch, so no running agent has to learn a tool mid-session: the tool catalog test keeps them present even with every tool group switched off.
- **The task is the Main's request.** The Bot is told "another agent added this task" (`createdBy: {kind:"agent", agentId}`) and the description is quoted line by line and the title folded into one line, so they cannot pass for the user's answers in the same message. Deploy, push, delete and spending still wait for the user in the Bot's chat. A task the Main thought of without the user asking is the Main's to ask about first; the launch prompt says so. Nothing enforces it.
- **Launch prompt.** A Main in a project with at least one Bot gets the list (id, name, specialty) and the rules (`createBotDelegationLaunchPrompts`): give work to the Bot whose specialty fits even when the user did not name it, ask first for work the user did not ask for, do not wait or poll, the user answers a waiting task in the Bot's chat. No Bot, no addition. The list is the one at launch; a Bot added later is found with `list_project_bots`. A Main that was already running when the daemon updated has neither prompt nor tools until it is opened again. A live Claude or Codex session picking up a changed tool list or prompt mid-session was not tested with a real provider; nothing depends on it, because the tools do not vary with the Bots and the prompt is read once at launch.

### Results go back to the Main

When a task a Main gave ends, the daemon sends the Main one message, `bot-task-result:<taskId>:<attempt>`, with the `bot-task` source (it reads as a completed `bot_task` call, not a user bubble).

| The task                              | The Main is told                            |
| ------------------------------------- | ------------------------------------------- |
| `done`, `failed`                      | the Bot's result or reason                  |
| cancelled by the user                 | that the user cancelled it                  |
| cancelled because the Bot was removed | that it was cancelled for that reason       |
| `waiting_user`                        | nothing; the user answers in the Bot's chat |
| cancelled by the Main itself          | nothing                                     |

- **Where it is kept.** `resultDelivery: { attempt, outcome, text, state }` on the stored task, never on the wire. The state is `pending`, `delivered` or `recipient_closed`; the outcome is copied in, so a task run again before delivery still tells what happened. A result that has not arrived is never pruned with old finished tasks. A task run again that ends again has a new `attempt`, so a new message. A cancel of a task that has not run since its last result keeps the same `attempt` and is not told again (the id would repeat).
- **Behind the Main's turn.** The message is queued with the default behavior and `unarchive: false`: it never cuts a turn short and never wakes an archived Main. A Main archived or deleted before it arrives ends the record as `recipient_closed` (`BotTaskResultNotifier` looks again whenever an agent record changes).
- **Delivered once.** The send goes through `MessageReceipts.accept`; the queue completes the receipt when the Main takes the message, and only then does `onDelivered` mark the record `delivered`. A restart that finds the receipt marks the record without sending (tested through the real queue). A restart with the message still in the queue finds it there. What this does not cover: the queue decides whether an interrupted dispatch reached the Main by reading the Main's history, and when that read fails it sends again ("a repeat is recoverable and a lost message is not", `agent-messages/delivery.ts`). So the guarantee is once under the queue's own rule, and a second copy is possible only when the history cannot be read at a restart.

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

A Bot with a queued task and no live agent (never opened, cleared, archived) gets one from the daemon, once. Nothing opens for a Bot with no queued task: `/clear` with an empty queue leaves the Bot without an agent until the user writes.

- **Same agent as the app's.** `BotAgentOpener` (`agent/bots/agent-opener.ts`) creates it through the path a client's `create_agent_request` takes: the Bot's directory becomes a workspace and project (so project memory works), the config is resolved the same way, and the stored record, the launch prompt (project memory, task rules) and the preapproved tools come out the same. The prompt, the start mode, the provider pick and the metadata live in `packages/protocol/src/bot-agent-launch.ts`; the app and the daemon both import them, so there is one copy. The provider and model are the profile's; a profile that names none gets the first provider the host reports ready, as the app picks. The mode is the app's too (`acceptEdits` for Claude), so the ceiling for workers and schedules is unchanged. Daemon-opened agents differ only in what has no source: no first message (the task arrives through the queue) and so no title or workspace name taken from it.
- **Default Bot.** It opens in its own directory, tagged `personal-assistant` with the project layout, which is what the app does on a host with `botProjectMemory`; the existing move of old memory runs at launch and the opener touches no file of the directory. It does not open while the Bot has no name or no icon decision, because the app shows the naming conversation, not the chat, in that state: an agent opened then would work out of sight and the user's first message would try to make a second one. A specialist opens at once; its directory exists from the day the profile was made.
- **One agent.** Every creation for a Bot, the daemon's and the client's, runs through `BotAgentGate` (`agent-gate.ts`) one at a time and looks for the Bot's agent again once it has its turn. Two tasks arriving together make one open, because a Bot has at most one open in flight. A client that creates an agent for a Bot (`alp.bot`, no parent) that already has a live one is refused with code `bot_agent_exists`. The refusal is typed on the wire: `agent_create_failed` and the `agent.create.response` payload (and its `creation` snapshot) carry `errorCode: "bot_agent_exists"` and `existingAgentId`, both optional, so an older client only sees the message. `DaemonClient.createAgent` throws `AgentCreateError` (a `DaemonRpcError`; `message` is the daemon's text, `code` and `agentId` are set) for any coded refusal, and a plain `Error` when the daemon sends no code. The gate lives in the process: a restart takes the creation that was running with it, and what survives is the stored agent record, which `findAgent` reads. The app handles the refusal ([In the app](#in-the-app)).
- **Failure keeps the task.** A Bot that cannot be opened keeps its queued tasks; nothing is marked `failed`. `queues[].blocked` says why (it is `null` once the Bot has no queued or running task, and the clients are told), and the daemon tries again after 30 s, then 60 s, then 120 s up to 5 min. Opening runs in the background with a 2 min limit, so a slow provider start holds up that Bot only. A Bot removed while its agent is being made has the new agent archived, and the workspace and project that creation registered are taken back with it; a workspace the Bot already had, and its memory directory, stay, as they do when a Bot is removed after its agent opened. A provider that is still loading counts as `opening`; `no_ready_provider` is never reported for it. A change that may fix it (a provider's state changes, a profile is created or edited) tries at once; a failed create waits out its time, except after a profile edit.

| `blocked`            | Meaning                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `null`               | the Bot has an agent                                                                                     |
| `opening`            | the daemon is making the agent now                                                                       |
| `no_agent`           | no agent and nothing has tried yet, or no queued task                                                    |
| `no_ready_provider`  | the profile names no provider and none is enabled and ready                                              |
| `provider_not_ready` | the profile's provider is missing, disabled or in error, or its last turn failed for want of credentials |
| `model_not_found`    | the profile's model is not one its provider lists                                                        |
| `not_set_up`         | the default Bot has no name or icon decision yet; its first chat in the app sets them up                 |
| `open_failed`        | creating the agent threw (for example a mode the provider does not offer); the daemon log has it         |

The values are `BOT_QUEUE_BLOCKED` in `packages/protocol/src/bot-tasks.ts`. Clients turn a code into words. The app (`describeBlocked`, `copy.blocked`) shows a card only when the user has something to do (`not_set_up`, `no_ready_provider`, `provider_not_ready`, `model_not_found`, `open_failed`), a muted line for `opening`, and the same kind of line for a code it does not know; `no_agent` shows nothing, since Alp opens the Bot by itself. A card appears only while the Bot has a queued task.

A task file that cannot be read is never overwritten. Every list and write fails with an error naming the path, and no task runs until it is fixed; the daemon still starts.

## Wire

`server_info.features.botTasks` gates everything (`COMPAT(botTasks)`): the task RPCs, the `bot.tasks.update` event and `callerAgentId` on `bot.task.create|cancel.request`. There is no separate flag for the event or for an agent adding tasks, because no release has `botTasks` without them. Names follow [RPC namespacing](rpc-namespacing.md): `bot.tasks.list`, `bot.task.create|update|cancel|move|requeue|reply`, each a `.request`/`.response` pair, and the event `bot.tasks.update`. `move` only knows `to: "first"`. `reply` carries the client's own `replyId`; the same id sent again changes nothing, whatever the task did meanwhile. `bot.tasks.update` is an event a client subscribes to, like the other session events (`session.events.set_subscription` with `events: ["bot.tasks.update"]`, readable with `workspace.read`; a client without that right is not sent it and a client that did not subscribe is not either). Each update carries the whole list of every Bot that changed, in queue order, and its `queues` entry: replace what you hold for those Bots. The daemon listens to the task file only while some source of the session subscribes; pushes that were waiting when the last one left are dropped. A client that only calls `bot.tasks.list` gets no updates, and `client.observeBotTasks()` throws when the host has no `botTasks`. A source that cannot own subscriptions (a legacy client) is never sent the event, even when it asks.

The order that loses nothing: **subscribe first, then list**. A change between the two reaches you as an update, and the session sends its updates and list answers in the order it read the store, so a list answered after an update is never older than it. After a reconnect the client subscribes again by itself with a new subscription id; changes made while the connection was down are not replayed, so list again each time the subscription's `snapshot` callback runs (the first time and after every reconnect).

```ts
const observation = client.observeBotTasks(); // throws when the host has no botTasks
observation.subscribe({
  snapshot: () => void client.listBotTasks().then(replaceAll), // first subscribe and every reconnect
  update: (message) => {
    if (message.type === "bot.tasks.update") replaceBots(message.payload); // tasks + queues
  },
  error: () => undefined,
});
// later: await observation.release();
```

## CLI

`alp bot task ls|add|edit|cancel|first|retry|reply`. A task is its `#N` (with `--bot`, default `default`) or its id. The CLI cannot create a grant.

- **A user's own terminal** (no `ALP_AGENT_ID`): every command writes as the user.
- **An agent** (`ALP_AGENT_ID` set and the daemon knows that agent): `reply`, `edit`, `first` and `retry` are refused with a message; `add` goes through the Main rules above and records the agent as the author; `cancel` works only on a task that agent gave; `ls` is unchanged. This keeps the answer to a waiting task with the user ([ADR 0007](decisions/0007-bot-and-tasks-ownership.md)).
- **A host without `botTasks`:** every command, an agent's included, is refused before anything is sent.
- **The check trusts the environment variable.** An agent that unsets it in the user's shell, or runs the client some other way, is the user's shell authority and is not stopped ([Known edges](#known-edges)).

## In the app

Code: `packages/app/src/bot/` (`bot-task-view.ts`, `bot-task-sync.ts`, `use-bot-tasks.ts`, `bot-reply.ts`), `stores/bot-task-store.ts`, `components/bot/tasks/`. Everything is behind `features.botTasks`: a host without it keeps the lists above the chat and no column.

- **One cache per host.** `stores/bot-task-store.ts` holds every Bot's tasks and queue state, never persisted. `acquireBotTaskSync` is reference-counted, so the Bot screen and the sidebar share one subscription and one list read. The list is read again each time the connection comes back, because a session that ends stops its updates.
- **Groups.** `groupBotTasks`: "Cần anh" (`waiting_user` and `failed`), "Đang làm", "Hàng chờ", "Đã xong" (`done` and `cancelled`, newest first). The sidebar count is `countTasksNeedingUser`, the same rule as the first group. The first queued task that has a reply is "Kế tiếp".
- **Layout.** The column sits beside the chat when the Bot's own area is at least 760 wide and the form factor is not compact; below that the same content opens in a sheet from a header button that carries the count. The open state is kept (`stores/bot-tasks-column-store.ts`).
- **`waitingReason`.** The app translates the code (`describeTaskNote`, `reasons` in `bot-tasks-copy.ts`); a code it does not know reads as a plain wait, never as the code. A Bot that asked has no code and its question shows in the chat and the detail.
- **Answering one task.** Picking a waiting row puts a chip above the Bot's message box (`EmbeddedComposer.reply`); the next send goes to `bot.task.reply` with a `replyId` of its own and is not a chat message. `createReplySender` makes a double tap one request and reuses the id when the same text is retried after a failure, so an answer the daemon did save is not saved twice. The pick lives in the Bot screen's frame: another Bot never inherits it, and it falls away when the task stops waiting. A failed send keeps the text and the chip, and the chip stays even if the task stops waiting meanwhile (`use-bot-reply.tsx`; losing the chat for a moment, as when the host drops, only hides it): a retry then finishes if the daemon had saved the answer (its `replyId` is on the task) and otherwise says the task no longer waits, so it never turns into a chat message. Picking another task while an answer is out is ignored. With no agent there is no chat, so the row opens its detail.
- **Live updates.** `startSync` calls `client.observeBotTasks()` and reads nothing on a timer. Order: subscribe first; the observer's `snapshot` (the first time and after every reconnect) reads the whole list; an `update` replaces the lists of the Bots it names. Only `supportsBotTasks()` gates the sync. A host that has `botTasks` but cannot push shows the error state, not a poll (`bot-delegated.spec.ts` covers it). An update or the next successful read clears the "could not read" banner.
- **Joining the agent the daemon opened.** When the user's first message races a daemon open, `createAgent` throws `AgentCreateError` (from `@alp/client`). The app checks `code === "bot_agent_exists"` and takes `agentId` from the error, never the message text, then sends the text to that agent queued, with the create's `clientMessageId` as the message id so it arrives once (`createOrJoin` in `packages/app/src/bot/start-bot-agent.ts`). Any other failure is the caller's.
- **Fullscreen.** The chip goes into the composer's fullscreen header row (`fullscreenHeader`, beside the minimise button), not over the transcript.
- **The Main's strip.** `components/bot/delegated-tasks-track.tsx` is a `ComposerTrackPill` in `panels/agent-tracks.tsx`. It lists the tasks whose `createdBy` is that Main session (`selectDelegatedTasks`), nothing when there are none. One waiting task reads "DevOps · Chờ anh" with the orange mark, several read "N việc chờ anh", failures "N việc lỗi", otherwise "N việc đã giao". Rows are title, then "Bot · #N · state". A done, cancelled or failed task leaves 30 minutes after it last changed (`DELEGATED_FINISHED_VISIBLE_MS`); a failed one stays in the Bot's own column with its retry, and running it again brings it back to the strip. It reads the shared task cache, so it adds no list reads. A tap opens that Bot's chat; for a waiting task it also leaves a request in `stores/bot-reply-intent-store.ts` that `useBotReplyController` turns into the chip once the Bot's chat can take the answer. The request is used once and expires after 15 seconds, so a Bot with no open chat leaves the task to be picked by tapping it there. The request carries the host (`serverId`) and is ignored on another host's screen. The Bot screen opens the Bot of the host the app lists Bots from, and `/bot?id=` carries no host, so a tap from a Main on another host does not navigate: it names the Main's host, where the task's Bot is, and the host the app shows (`mismatchedBotHost`). The sidebar rows come from that same host and need no guard.
- **A Bot at a permission box.** The Bot runs in `acceptEdits`, so a command or an edit outside the project stops it at a permission request in its chat while its task stays `running`; the daemon does not know. The app reads the Bot agent's open requests (`bot-permission-wait.ts`: the agent's own list and the session's `pendingPermissions`, since an agent restored from the local cache has an empty own list). One count per Bot however many requests are open, added to the sidebar and the column header, with or without a task. A `running` task of that Bot reads "Chờ anh cho phép" in the Việc column (in the group that needs the user), and in the Main's strip as waiting. Pressing it shows the chat, where the one permission box is; no text answer is taken for it, so nothing is picked for reply. No daemon state or RPC is involved. The request survives a reload because the local replica cache keeps an agent's open requests: the daemon sends a request once, and its directory cursor says the cached agent is current.

## Known edges

- Unarchiving an old Bot chat (sending it a message after a new agent opened) is not guarded: the Bot then has two live agents, tasks go to the older one, and a running task on the newer one is released and redone. The same happens without the daemon opening agents.
- The credentials check on a failed turn is a text match on the provider's error; a provider that words it differently fails the task as before, and after five holds in a row the task fails with the provider's error.
- The time limit on opening stops waiting for a create that hangs; the create keeps the Bot's gate, so later opens and the app's own create for that Bot wait behind it until the daemon restarts.
- The CLI check on an agent depends on `ALP_AGENT_ID`: an agent that unsets it, or reaches the daemon some other way, has the user's shell authority and gets the user's rights ([CLI](#cli)).
- Tasks of a removed Bot cannot be changed, answered or run again; they stay as a record.
- A cancel interrupts the turn that is running when the task was delivered and not yet over. If the user chatted into that same turn, the chat is stopped with it: a turn is not split.
- Workers a Bot started before the daemon stops its turn are only told about the cancel when the Bot waits for them; the Bot decides what to stop. The notice says who cancelled: the user, or the agent that gave the task ("not the user's words").
- The worker flow (a Bot ending its turn while its worker runs) relies on `getAgentWaitingOn`; it is covered by unit tests with fakes and not by a real worker.
- An agent the daemon opened has no title until the Bot's first turn names it, and its workspace is named after the directory.
- The app's first-Bot start ignores the profile's provider and model (it picks the first ready provider); the daemon uses the profile's, so a default Bot with a provider set in its profile starts on that provider only when the daemon opens it.
- An agent that is neither a Bot nor a worker counts as a Main, so one created detached, or one a Bot's schedule starts, can give its Bot a task. It is limited like any Main (10 open) and still cannot approve anything for the user.
- A Main archived in the moment between the daemon's check and the queue's dispatch can have its result recorded `delivered` without a message; nothing is lost that the Main could read.
- Main and Bot must be on the same host. A Main on another host cannot give a task.
- A Main archived while its Bot works never hears the result (`recipient_closed`); the task itself is unaffected.
