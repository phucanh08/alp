# 0003 — Namespace new WebSocket RPCs

## Status

Accepted

## Context

Correlated session RPCs share a prefix so clients can derive the response type from the request type.

## Decision

Use dotted names and a final direction segment for new session RPCs.

## Consequences

Choose one prefix for a request and its replies. Follow [RPC namespacing](../rpc-namespacing.md) for finite streams and legacy-name migration.

Source: `docs/rpc-namespacing.md:3–34` and `packages/protocol/src/messages.ts:2846,6602`.
