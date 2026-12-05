# 0006 — Keep new UI off useUnistyles

## Status

Accepted

## Context

The hook subscribes a component to Unistyles runtime changes. In Alp, those subscriptions caused repeated React renders in warm subtrees.

## Decision

Reject new calls to `useUnistyles()`, including additions in files with existing lint exemptions.

## Consequences

Use the alternatives in [Unistyles Gotchas](../unistyles.md). The [lint configuration](../../.oxlintrc.json) tracks exemptions for existing imports as a list that can shrink. Review catches new calls in files already covered by an exemption.

Source: `docs/unistyles.md:7–15` and `.oxlintrc.json:318–320` and `.oxlintrc.json:405`.
