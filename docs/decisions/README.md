# Architecture decision records

| ADR                                                                                              | Status   | Job                                                         |
| ------------------------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------- |
| [0001 — Evolve the WebSocket protocol across releases](0001-websocket-protocol-compatibility.md) | Accepted | Change the wire schema or retire a compatibility shim.      |
| [0002 — Evolve JSON stores through their schemas](0002-json-store-evolution.md)                  | Accepted | Change persisted JSON while keeping older records readable. |
| [0003 — Namespace new WebSocket RPCs](0003-websocket-rpc-naming.md)                              | Accepted | Name a new session RPC and its replies.                     |
| [0004 — Preserve Paseo compatibility at the Alp fork boundary](0004-alp-fork-identity.md)        | Accepted | Decide which identifiers a rename can touch.                |
| [0005 — Run targeted tests locally](0005-targeted-local-tests.md)                                | Accepted | Choose local checks and reserve full suites for CI.         |
| [0006 — Keep new UI off useUnistyles](0006-ban-new-use-unistyles-calls.md)                       | Accepted | Choose a theme-reactive styling pattern for new UI.         |
| [0007 — The daemon owns Bots and their tasks](0007-bot-and-tasks-ownership.md)                   | Accepted | Decide who stores, runs and answers Bot tasks.              |
