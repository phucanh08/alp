# Fork identity

Alp is a personal fork of Paseo. Everything that names the product, the packages, the CLI, the
desktop app, env vars and on-disk paths says `alp`. A fixed set of `paseo` strings stays, because
something outside this repo depends on the exact bytes. This doc lists them. `git grep -i paseo`
must only hit these.

## Side by side with Paseo

| What                | Paseo               | Alp               |
| ------------------- | ------------------- | ----------------- |
| Home                | `~/.paseo`          | `~/.alp`          |
| Dev home            | `.dev/paseo-home`   | `.dev/alp-home`   |
| Daemon port         | `6767`              | `6868`            |
| Env vars            | `PASEO_*`           | `ALP_*`           |
| CLI                 | `paseo`             | `alp`             |
| npm scope           | `@getpaseo/*`       | `@alp/*`          |
| Desktop app id      | `sh.paseo.desktop`  | `dev.alp.desktop` |
| Desktop link scheme | `paseo://`          | `alp://`          |
| Project config      | `paseo.json`        | `alp.json`        |
| Plugin manifest     | `paseo-plugin.json` | `alp-plugin.json` |

Alp never reads `~/.paseo` and never migrates from it. The dev daemon keeps port `6768`.

## Kept on purpose

### App to daemon wire

The Paseo app from the App Store and Play Store must keep connecting to an alp daemon, over the
relay or the LAN. Every machine-read string the daemon sends or accepts stays byte for byte. See
[protocol-compatibility.md](protocol-compatibility.md). TypeScript names, files and variables in
`packages/protocol` were renamed; the values on the wire were not.

- RPC and message types: `paseo_worktree_list_request`, `paseo_worktree_archive_request`,
  `create_paseo_worktree_request` and their `_response` pairs.
- Fields: `isPaseoOwnedWorktree`, `paseoTools`, `paseoOnly`, `isPaseo`.
- WebSocket auth subprotocol `paseo.bearer.<token>`.
- Agent labels: `paseo.parent-server-id`, `paseo.parent-agent-id`, `paseo.open-agent-tab.*`,
  `paseo.schedule-id`, `paseo.schedule-run`. The reserved caller label prefix stays `paseo.`.
- Attachment MIME types: `application/paseo-review`, `application/paseo-forge-issue`,
  `application/paseo-forge-change-request`.
- Timeline tool call ids: `paseo-agent-message:`, `paseo-change-request:`, `paseo-system:`.
- Provider snapshot hash seeds: `paseo.providers-snapshot/1`, `paseo.provider-result/1`.
- The daemon's MCP server name `paseo`, so tool names stay `mcp__paseo__*`, `paseo_*`,
  `paseo.<tool>`, and the app recognizes them. All `paseo_<snake>` tokens are kept for the same
  reason, including a few internal ones (`paseo_frame`, `paseo_capture_entries`).
- Plugin requirement key `requirements.paseo` (manifests and the plugin registry).
- Pairing links: `https://app.paseo.sh/#offer=...`, so the Paseo app can scan an alp QR code.

Human-readable text in payloads (error messages, descriptions) says Alp.

### Relay

The relay server is Paseo's. Nothing sent to it changes: host `relay.paseo.sh`, the Noise prologue
`paseo-relay-e2ee/1` (see [relay-endpoint-security.md](relay-endpoint-security.md)),
`packages/relay/wrangler.toml`, and the `PASEO_RELAY_UPSTREAM`, `PASEO_RELAY_HOST`,
`PASEO_RELAY_PORT`, `PASEO_RELAY_MIN_CLUSTER_SIZE` variables read by the relay servers.

### Paseo services and upstream

- URLs on `paseo.sh` and its subdomains (`app.`, `relay.`, `hub.`, `plugins.`), the hub and
  plugin registry headers `x-paseo-daemon-id`, `x-paseo-session-protocol`, `X-Paseo-Install`.
- GitHub `getpaseo/paseo` (URLs, issue links, fixtures that split it into owner `getpaseo` and
  repo `paseo`), `getpaseo.github.io`, `ghcr.io/getpaseo`, `npmjs.com/package/@getpaseo/*`.
- `LICENSE` files: copyright and attribution stay.

### Mobile apps

The iOS and Android apps are still Paseo. These are untouched:

- `packages/app/app.config.js`, `eas.json`, `.eas/`, `fastlane/`, `packages/app/plugins/`, the
  native `ios/` and `android/` directories, Swift/Kotlin/C++ sources, `expo-module.config.json`,
  and store/F-Droid metadata.
- Bundle and package ids `sh.paseo`, `sh.paseo.debug` and the native module package names.
- Native module names (`PaseoTerminal`, `PaseoHardwareKeyboard`, ...) and the module directories
  `packages/app/modules/paseo-*`.
- The mobile URL scheme `paseo://` in mobile e2e scripts and Maestro flows.
- Build env read by the mobile config: `PASEO_FDROID_BUILD`, `PASEO_WATCHDOG_BUILD`,
  `PASEO_PROFILE_BUILD`, `PASEO_DIAGNOSTIC_REVISION`, `PASEO_DIAGNOSTIC_BUILD_TIME`.
- Brand assets in `assets/brand/` and `packages/app/assets/` (`Paseo.icon`, `paseo-*.svg`).

## Updates are off

- Desktop: `electron-builder.yml` has `publish: null`, so builds carry no update feed and never
  install a Paseo release. An update check reports an error and does nothing.
- Daemon: the default self-update runtime refuses `npm install -g <cli>@latest`. The fork is not
  published to npm and the public name is not ours.
