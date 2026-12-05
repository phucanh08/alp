# 0004 — Preserve Paseo compatibility at the Alp fork boundary

## Status

Accepted

## Context

Alp runs alongside Paseo state and serves clients that still use Paseo identifiers.

## Decision

Give Alp its own local identity and preserve machine-read Paseo identifiers where existing clients and upstream services depend on them.

## Consequences

Check the [fork identity guide](../fork-identity.md) before renaming any identifier. Use its Alp defaults for production daemon configuration and its compatibility inventory for the wire, relay, and native apps.

Source: `docs/fork-identity.md:3–30`, `packages/server/src/server/alp-home.ts:15`, `packages/protocol/src/ssh-transport.ts:1`, and `packages/protocol/src/messages.ts:3072`.
