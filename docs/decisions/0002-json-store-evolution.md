# 0002 — Evolve JSON stores through their schemas

## Status

Accepted

## Context

A new daemon may open JSON records written before a field existed.

## Decision

Use optional fields and defaults to evolve JSON stores without a general schema-versioning or migration framework. Keep coordinated writes behind store APIs.

## Consequences

Check how older JSON records read before changing a schema. Consult the [data model](../data-model.md) for store-specific write guarantees, targeted backfills, and the daemon database's separate migration model.

Source: `docs/data-model.md:35–45`, `docs/data-model.md:189–195`, and `packages/server/src/server/persisted-config.ts:41–47`.
