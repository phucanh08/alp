# 0005 — Run targeted tests locally

## Status

Accepted

## Context

Full suites can exhaust a developer machine's resources when agents run tests concurrently.

## Decision

Run the relevant test files locally and use CI for full-suite verification.

## Consequences

Apply the local scope in [Critical rules](../../AGENTS.md#critical-rules) and use the existing jobs for broader coverage. See [Testing](../testing.md) for test design.

Source: `AGENTS.md:142–148` and `.github/workflows/ci.yml:106–138`.
