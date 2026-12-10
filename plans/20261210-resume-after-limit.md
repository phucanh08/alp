# Resume a Main after its usage limit resets

Request: "nếu main đang chạy mà bị limit thì khi hết limit phải tự làm tiếp việc đang dở".

## Shape

1. Providers put `usageLimit: { resetsAt: string | null }` on `turn_failed` (agent-sdk-types). Claude
   and Codex fill it in. Provider plugins can, through `ProviderError.usageLimit`.
2. `agent/usage-limit-resume/` owns the pending resume: a record per agent in
   `$ALP_HOME/usage-limit-resumes.json`, the clock, and the rules for when it ends.
   `AgentManager` tells it about prompts, turn ends and Stop before anyone else hears of them.
3. The continuation goes through the saved agent message queue under a fixed message id, so a
   crash or retry cannot deliver it twice.
4. The wait is a daemon background work item (`kind: "usage-limit"`, optional `resumesAt`), so the
   agent shows as waiting and the existing stop RPC cancels it.

## Acceptance criteria

| #   | Done when                                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Claude `rejected` + `rate_limit`, and Codex `usageLimitExceeded`, give a limit with the right reset. Recorded texts parse. Overloaded, short 429, auth, billing, credits and quota errors give none. |
| 2   | A pending resume fires after a restart, and at once when it is overdue. Time is read from the wall clock at least every minute, so sleep does not delay it.                                          |
| 3   | One minute after the reset the agent gets one system notification in the same session, mode and model. A prompt rejected before any work is in both providers' history.                              |
| 4   | Still limited: waits for the new reset. Unknown reset: known exhausted window, then 30 min doubling to 24 h. Stops after 12 continuations in a row with no progress.                                 |
| 5   | Ends on a user prompt, Stop (also while idle), cancel, archive, delete, or a turn that succeeds before the reset. Automated prompts that hit the limit keep it.                                      |
| 6   | One continuation per limit across retry, restart and a turn in flight. Several agents start at least 10 s apart.                                                                                     |
| 7   | Pill and row show when it continues, with Cancel, in every locale. Older clients parse every message.                                                                                                |
| 8   | No error or finished attention while waiting. A watching caller gets one "hit its usage limit" notice, then the real outcome.                                                                        |

## Steps

- [x] Limit readers for Claude and Codex, with recorded shapes and negative cases
- [x] Resume module and store, with a controlled clock
- [x] AgentManager, message source, finish subscriptions, bootstrap
- [x] Protocol fields, app UI, locales
- [x] End-to-end on an isolated daemon, screenshots
- [x] Docs
- [x] Review, two rounds
