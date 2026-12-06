# Design MCP

`alp-design` is a read-only stdio MCP server over a pinned snapshot of the [TavrixUI](https://github.com/phucanh08/TavrixUI) catalog. An agent reads a design from it, then the worker applies that design to Alp's own React Native components. The server never writes to the repo and never returns component source.

## Run

```bash
node scripts/design-mcp/server.mjs                 # stdio server
node scripts/design-mcp/smoke.mjs approval-gates   # real MCP client: initialize, tools/list, design_list, design_get
claude mcp add alp-design -- node "$PWD/scripts/design-mcp/server.mjs"
```

Tools: `design_list` (filter by `section`, `access`, `query`) and `design_get` (`id`). Every response carries `upstream.repo` and `upstream.revision`.

## Snapshot

`scripts/design-mcp/catalog.json` is generated, so do not edit it. Refresh it from a TavrixUI checkout and commit the result with the revision it prints:

```bash
node scripts/design-mcp/sync.mjs /path/to/TavrixUI
```

The snapshot keeps metadata and docs (usage, props, keyboard, accessibility, motion, responsive notes) and the upstream path of each source file. Source stays upstream: many entries are `access: "pro"` and are not installable from the TavrixUI registry, so read them there and check the license before copying code.

## Applying a design

TavrixUI is web CSS and Tailwind. Take the structure, hierarchy, states and accessibility rules, and rebuild them with Unistyles tokens and the shared `Button` ([design.md](design.md)). Do not port CSS.

The permission card in `packages/app/src/components/approval-gate-card.tsx` was built this way from `approval-gates`. Its test ids are anchors for the e2e helpers in `packages/app/e2e/support/helpers/permissions.ts`.
