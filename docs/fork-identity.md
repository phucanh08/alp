# Fork identity

Alp is a personal fork of Paseo. Use Alp for the fork’s packages, CLI, desktop app and daemon
configuration. Keep Paseo identifiers for the compatibility and upstream boundaries below.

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
  `paseo.schedule-id`, `paseo.schedule-run`, `paseo.utracode*` ([utracode.md](utracode.md#opt-in)). The reserved caller label prefix stays `paseo.`.
- Attachment MIME types: `application/paseo-review`, `application/paseo-forge-issue`,
  `application/paseo-forge-change-request`.
- Timeline tool call ids: `paseo-agent-message:`, `paseo-change-request:`, `paseo-system:`.
- Provider snapshot hash seeds: `paseo.providers-snapshot/1`, `paseo.provider-result/1`.
- The daemon's MCP server name `paseo`, so tool names stay `mcp__paseo__*`, `paseo_*`,
  `paseo.<tool>`, and the app recognizes them. Keep the protocol tokens, including the plugin transport’s `paseo_frame`.
  Local shell helpers such as `configure_dev_alp_home` use Alp names.
- Plugin requirement key `requirements.paseo` (manifests and the plugin registry).
- Pairing links: `https://app.paseo.sh/#offer=...`, so the Paseo app can scan an alp QR code.

Human-readable text in payloads (error messages, descriptions) says Alp.

### Relay

The relay server is Paseo's. Nothing sent to it changes: host `relay.paseo.sh`, the Noise prologue
`paseo-relay-e2ee/1` (see [relay-endpoint-security.md](relay-endpoint-security.md)),
`packages/relay/wrangler.toml`, and the `PASEO_RELAY_UPSTREAM`, `PASEO_RELAY_HOST`,
`PASEO_RELAY_PORT`, `PASEO_RELAY_MIN_CLUSTER_SIZE` variables read by the relay servers.

### Paseo services and upstream

- URLs on `paseo.sh` and its subdomains (`app.`, `relay.`, `hub.`, `plugins.`), the upstream Hub package `@getpaseo/hub` and its server-side `PASEO_HUB_*`
  settings, and the Hub and plugin registry headers `x-paseo-daemon-id`, `x-paseo-session-protocol`, `X-Paseo-Install`.
- GitHub `getpaseo/paseo` (URLs, issue links, fixtures that split it into owner `getpaseo` and
  repo `paseo`), `getpaseo.github.io`, `ghcr.io/getpaseo`, `npmjs.com/package/@getpaseo/*`.
- `LICENSE` files: copyright and attribution stay.

Help and docs links the app shows are the exception: they point at Alp's repository and
`public-docs/`, all defined in `packages/app/src/constants/alp-links.ts`. Paseo's public plugin
catalog (`getpaseo/plugins`) stays.

### Mobile apps

The iOS and Android apps are still Paseo. These are untouched:

- `packages/app/app.config.js`, `eas.json`, `.eas/`, `fastlane/`, `packages/app/plugins/`, the
  native `ios/` and `android/` directories, Swift/Kotlin/C++ sources, `expo-module.config.json`,
  and store/F-Droid metadata. The app name there is `Paseo`, so the web and desktop page title
  is written in `packages/app/public/index.html` instead of Expo's `%WEB_TITLE%`.
- Bundle and package ids `sh.paseo`, `sh.paseo.debug` and the native module package names.
- Native module names (`PaseoTerminal`, `PaseoHardwareKeyboard`, ...) and the module directories
  `packages/app/modules/paseo-*`.
- Native view IDs shared with JavaScript: `paseo-end-pin` (`packages/app/src/agent-stream/native-end-pin.tsx`)
  and `paseo-terminal-input` (`packages/app/src/terminal/native-renderer/terminal-input.types.ts`).
  The native side matches them by string, so the JavaScript constants keep the native value.
- The mobile URL scheme `paseo://` in mobile e2e scripts and Maestro flows.
- Build env read by the mobile config: `PASEO_FDROID_BUILD`, `PASEO_WATCHDOG_BUILD`,
  `PASEO_PROFILE_BUILD`, `PASEO_DIAGNOSTIC_REVISION`, `PASEO_DIAGNOSTIC_BUILD_TIME`.
- Brand assets in `assets/brand/` and `packages/app/assets/` (`Paseo.icon`, `paseo-*.svg`).
- The committed mobile icons keep the Paseo butterfly: `packages/app/assets/images/icon.png`,
  `android-icon-*`, `notification-icon.png`, `splash-icon.png`, `Paseo.icon` and the F-Droid
  store icon. No script regenerates them; `assets/brand/build-alp-icons.mjs` covers only the
  alp wordmark for web, website and desktop. Re-creating a mobile icon means drawing it again.

## Paseo plugins

Alp loads plugins written for Paseo without changes, so one plugin package runs in both. Each shim
is tagged `COMPAT(paseo-plugins)`; `rg "COMPAT\(paseo-plugins"` lists them. Keep these aliases when
renaming plugin-facing names:

| Paseo plugin uses                              | Alp serves                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `paseo-plugin.json`                            | Read when `alp-plugin.json` is absent. `alp-plugin.json` wins.    |
| `@getpaseo/plugin` and every subpath           | The matching `@alp/plugin` entry, with the same import boundaries |
| `import type` from `@getpaseo/protocol`        | Skipped like `@alp/protocol` types; no local install needed       |
| `context.paseo` on server and command contexts | The same object as `context.alp`                                  |
| `usePaseo`, `getPaseoClient`                   | `useAlp`, `getAlpClient`                                          |
| Panel ids `paseo/<panel>`                      | `alp/<panel>`. Reading a tab back returns `alp/<panel>`.          |
| `PASEO_HOME` in the plugin process             | The daemon's `ALP_HOME`, replacing any inherited value            |

The plugin ID `paseo` is reserved, like `alp`. Other packages a Paseo plugin imports, such as
`@getpaseo/client`, are ordinary dependencies, as in Paseo: type-only imports are erased and
runtime imports bundle from the plugin's own `node_modules`. Plugin processes and manifest
`build` commands get `PASEO_HOME` so a Paseo plugin's data lands in Alp's home, such as
`$ALP_HOME/plugin-data/<id>`, even when a Paseo agent started the daemon. Agents and terminals
keep the `PASEO_HOME` they inherit. Built-in plugins run inside the daemon and get no override.

## Updates

- Desktop: updates come only from the GitHub Releases of `phucanh08/alp`, never from a Paseo
  repository. Alp Desktop has two channels, **Stable** and **Beta**. A stored `nightly` (the Paseo
  channel list) reads as Beta. The repository also holds older `v*` tags and Android releases, so
  `app-update-feed.ts` picks the release itself from `desktop-vX.Y.Z` and `desktop-vX.Y.Z-beta.N`
  tags and points electron-updater at that release's download folder; electron-updater's GitHub
  provider cannot do this because it reads the tag as a semver version. Stable takes the newest
  Stable. Beta takes the newest of Beta and Stable, by version. Neither downgrades. A release with
  no manifests reports "no update", not an error.
- The repository name is written in three places that must agree: `APP_UPDATE_REPOSITORY` in
  `app-update-feed.ts`, `publish:` in `electron-builder.yml` (it writes `app-update.yml`, which
  electron-updater reads for its cache folder), and the release links in `packages/app`. A bulk
  rename of `paseo` to `alp` must not touch them: `app-update-feed.test.ts` spells out
  `phucanh08/alp` and fails if the feed names any other repository.
- macOS: the app is ad-hoc signed, so its designated requirement is a `cdhash` that changes with
  every build, so a new build cannot satisfy the requirement Squirrel.Mac checks against the running
  app. macOS therefore reports
  the new version and the **Update** button opens that tag's GitHub Release page. Nothing is
  downloaded, `quitAndInstall` is never called and nothing installs on quit, in any update mode.
  Windows and Linux download and install in the app. Revisit this when macOS builds get a stable
  Developer ID signature.
- Daemon: the default self-update runtime refuses `npm install -g <cli>@latest`. Rebuild from source
  to update the fork.
