# 0007 — The daemon owns Bots and their tasks

## Status

Accepted

## Context

A Bot is an agent that outlives chats, runs on one host and is driven from several clients. A Main agent can give it work, and a task can wait for the user's answer. Without one owner for the records and one rule for who may answer, two devices, a restart or an agent in a terminal could each see a different list, start two tasks at once or approve work for the user.

## Decision

- **The daemon is the only source of Bot profiles and task rows.** The app keeps an unpersisted cache and re-reads it on connect and reconnect.
- **A Bot does one task at a time.** The store enforces it: a write that leaves a Bot with two running tasks fails.
- **A task a Main gives is not the user's consent.** A Main cannot grant a permission or answer for the user, and deploy, push, delete and spending wait for the user's own yes in the Bot's chat.
- **A result reaches the Main once, within the recorded limits.** Delivery goes through message receipts; a second copy is possible only when the Main's history cannot be read at a restart (see [Known edges](../bot-tasks.md#known-edges)).
- **Only the user answers a waiting task.** A reply, edit, move to first or run-again comes from the user's client or terminal. The CLI of an agent (`ALP_AGENT_ID` set) is refused for those four ([CLI](../bot-tasks.md#cli)).

## Consequences

A client never decides what a Bot does or owns; it renders what the daemon sends and asks the daemon to change it. The reasons and the known gaps are in [Bot tasks](../bot-tasks.md) and [Bot](../bot.md). The CLI rule trusts the environment variable, so an agent that unsets it has the user's shell authority and is not stopped.

Source: `docs/bot-tasks.md` (States, Who can do what, One task at a time, Results go back to the Main, CLI, Known edges) and `docs/bot.md` (Several Bots, Permissions and waiting for you).
