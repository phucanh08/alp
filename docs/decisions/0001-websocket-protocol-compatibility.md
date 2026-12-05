# 0001 — Evolve the WebSocket protocol across releases

## Status

Accepted

## Context

The app and daemon ship independently, and either side of a connection can be older.

## Decision

Keep the wire contract compatible across versions. Gate new feature requirements on advertised capabilities and tag temporary compatibility shims with `COMPAT(...)`.

## Consequences

Review schema changes in both version directions. Use the shim's removal condition to plan cleanup. See [Protocol compatibility](../protocol-compatibility.md) for the schema and feature rules.

Source: `CLAUDE.md:153–156`, `docs/protocol-compatibility.md:131–145`, and `packages/client/src/daemon-client-core.ts:473`.
