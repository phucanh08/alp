# Plugins

Local plugins contribute daemon RPCs, native app surfaces, workspace panels, Command Center items,
keyboard shortcuts, client slash commands, timeline items, notifications, header buttons, composer pills, app themes, composer attachment sources, and settings screens.
Alp executes `index.server.ts` in a subprocess and `index.client.tsx` in every connected app.

> **Trust every plugin you add.** `alp plugin add` and `alp plugin install` mean “I trust this codebase.” Plugins are unsandboxed: server code and preparation commands run with the daemon user's access on the daemon host, and client contributions run inside Alp. The repository's dependencies and future updates are part of that trust decision. With `--host`, preparation runs on that remote daemon host.

## Install a directory source

Create a typecheckable plugin project, install its development dependencies, then install it into
the daemon. `init` only writes the project files; it does not run the package manager.

```bash
alp plugin init /absolute/path/to/my-plugin
# Or add --server-only for a daemon-only plugin without client UI or React dependencies.
cd /absolute/path/to/my-plugin
npm install
npm run typecheck
alp plugin install /absolute/path/to/my-plugin
alp plugin install /absolute/path/to/my-plugin --id another-runtime-id
alp plugin ls
```

The daemon stores directory sources under the root `plugins` object:

```json
{
  "pluginsEnabled": true,
  "plugins": {
    "my-plugin": {
      "source": "directory",
      "path": "/absolute/path/to/my-plugin",
      "enabled": true,
      "required": true
    }
  }
}
```

Installed plugins are disabled unless `pluginsEnabled` is `true`. Built-in plugins remain active.
Changing that root field is runtime-safe: run `alp reload` after editing `config.json`. Enabling
starts every configured, enabled plugin, while disabling tears them down without restarting the
daemon unless an enabled plugin is marked `required: true`. Plugin source entries remain
lifecycle-owned and do not reload from manual config edits.

Setting `required: true` on an enabled plugin makes it a hard dependency of the daemon. During
startup, `scheduleService.recover()` runs before plugins so downtime recovery keeps its cutoff,
`pluginRuntime.start()` starts plugins before `scheduleService.start()`, `restartRecovery`, and
client connections, and startup fails closed if `pluginsEnabled` is not `true` or any enabled
required plugin fails to start. If a running required plugin exits unexpectedly, the daemon sends
`alp:fatal` to the supervisor and shuts down with a non-zero exit code without restarting,
closing active agents and terminals. Reloading a required plugin validates and compiles from disk
before stopping the running subprocess, and fails closed if restarting still fails. Disabling or
removing a required plugin clears `required` intentionally without crashing the daemon. Use
`alp plugin require <id>` and `alp plugin unrequire <id>` (with `--offline` when the daemon is
stopped) or edit `config.json` to change this flag.

The directory contains a manifest declaring identity and Alp requirements, one optional entry per runtime, runtime-owned
directories, and local typechecking support. At least one entry is required.

```text
my-plugin/
  alp-plugin.json
  package.json
  tsconfig.json
  index.client.tsx
  index.server.ts
  client/greeting.tsx
  server/greeting.ts
  shared/greeting.ts
```

The generated `package.json` installs `@alp/plugin` and the other host modules as development
dependencies for local typechecking and tests. Alp compiles TypeScript and TSX and supplies the
runtime modules, so consumers do not install these packages when adding the plugin.

```json
{
  "id": "my-plugin",
  "requirements": { "paseo": ">=0.8.0" }
}
```

Declare the supported Alp range and keep it current when adopting newer APIs. See the
[requirements contract](../public-docs/plugins/reference.md#requirements), including legacy
manifests and prerelease matching. A directory without `alp-plugin.json` loads its
`paseo-plugin.json`, so plugins written for Paseo install unchanged; see
[fork-identity.md](fork-identity.md#paseo-plugins).

The config key is the runtime plugin ID. The manifest ID is the default selected during install;
`--id` overrides it. Existing configuration is not renamed when the manifest changes, and the
runtime does not compare the two IDs. The same directory can be installed under several config
keys.

Never enable plugins on a user's behalf without explicit permission. Before asking, check the
target daemon's current `pluginsEnabled` value. State that plugins are trusted, unsandboxed code:
backend code can access the daemon machine, while client contributions run inside the Alp app.

Source changes are explicit. Run `alp plugin reload <id>` to stop and fully tear down the old
plugin before compiling and starting from disk. A failed reload stays failed; Alp does not restore
the old code. Use `enable`, `disable`, and `remove` to manage one plugin. Removing a directory source
never deletes it. The global `pluginsEnabled` switch remains available.

## Client translations

Plugin runtime translations follow the connected app, so never send a daemon locale through RPCs or add plugin resources to the app catalog. The installation owns the translation engine; native portal bridges must carry it alongside RPC and client-state contexts. Keep host label resolution at presentation time so language changes preserve the installation lifetime.

The author contract is in [runtime translations](../public-docs/plugins/reference.md#runtime-translations).

## Built-in plugins

Built-in plugins ship from `plugins/<id>/`, with `alp-plugin.json`, `index.server.ts`,
`server/`, and optional client entry and icon. Add the plugin ID to `builtinPlugins` in
`packages/server/src/server/plugins/builtin/index.ts`; the workspace, build copy, and CI
checks cover that registry. Unlisted directories do not load.

The `worktree-include` built-in copies gitignored files selected by
[`.worktreeinclude`](../public-docs/worktrees/index.md#copy-local-files-with-worktreeinclude)
before setup and agents, through `worktree.create.after`.

The `cloudflared-tunnel` and `tailscale-funnel` built-ins register tunnel providers through
`server.registerTunnelProvider()`. Both start without installed binaries or credentials and report
availability through `status()`. `cloudflared-tunnel` runs quick tunnels only, with `--url` set to
the exposure target. Named Cloudflare tunnels are not supported: the Cloudflare dashboard sets
their routing, so their URL does not serve the exposure target. `tailscale-funnel` runs `tailscale funnel` in the foreground: with
`--bg`, tailscaled keeps the Funnel public after a crash with no owner.

Desktop packaging ships the entire built-in plugin directory as an external resource,
including declarations. The external esbuild compiler cannot read Electron's `app.asar`
filesystem, and packaging dependencies excludes `.d.ts` files needed for import validation.
Built-ins can import only host modules (`@alp/plugin/*`, `zod`) and Node built-ins:
outside the archive, nothing resolves an npm dependency, and the dist build test cannot catch
one because it resolves through the repository's `node_modules`.
The packaged-app smoke check requires every listed built-in to start without relying on
account credentials.

Built-ins run in process and remain active independently of `pluginsEnabled`. They are
absent from the installed plugin list and source configuration; their client bundles
appear in the plugin catalog. Editing one in development requires a daemon restart.
Directory, Git, and npm installs cannot use a built-in ID.

A provider registration with `requiresConfiguration: true` participates only while its ID exists
under `agents.providers`. Hoplite, fx, goose, and Hermes use this for catalog opt-in. Add writes `{ "enabled": true }`
without `extends`, so it selects the bundled adapter. Remove deletes the config entry; setting
`enabled: false` keeps the entry. The bundled JavaScript still loads at startup, but an absent
provider does not enter executable resolution or catalog discovery.

Provider plugins use separate installation and provider IDs. `muse-provider` registers the
selectable `muse` provider (Muse Code) and a usage source. Its `status({ launch })` reports
availability and a diagnostic after the daemon resolves the executable. Configure command,
environment, or enablement overrides under `agents.providers.muse`. Omit `extends` to keep
the bundled integration; an entry with `extends` shadows it with a custom provider. See
[provider contributions](plugins-sdk.md#contribute-a-provider) for the contract and
[Muse Code](../public-docs/supported-providers/muse-code.md) for setup, per-agent options, and version limitations.

## Install from a registry

`alp plugin add owner/slug` installs the registry's reviewed artifact by default.
Browse published plugins at [paseo.sh/plugins](https://paseo.sh/plugins).
Use `git:owner/repository` or a full Git URL for a Git source. Registry installs
keep the registry URL and ID, so update checks use its approved pin. Explicit version/ref
selection is unavailable for registry installs; install an explicit source to select your own.

Registry overviews are untrusted author content, even before installation. Render them with
`@alp/protocol/plugin-overview`: no raw HTML, HTTPS-only links and images, no relative
URLs, and isolated external links. The website adapter and corpus tests live in
`packages/website/src/plugins/overview.tsx` and `overview.test.tsx`; the reusable corpus is
`packages/protocol/tests/fixtures/plugin-overview.json`. A future app overview must share
this policy. Installed-plugin descriptions in the app remain plain text.

Use `host/owner/slug` for a registry at `https://host`, or set
`ALP_PLUGIN_REGISTRY` to change the default base (including a path prefix).
Private registry credentials live in daemon config under
`pluginRegistries: { "host": { "authorization": "Bearer token" } }`.
Restart your daemon after changing these startup settings. Credentials go only to the registry,
never artifact hosts or redirects. Git/npm use their own host authentication.

The [open registry protocol](https://github.com/getpaseo/plugins/blob/main/PROTOCOL.md)
owns static hosting, record shapes, pins, and advisory install counts.

## Install a Git source

GitHub repositories use `git:owner/repository` or `github:owner/repository`. Other hosts use a Git
URL.

```bash
alp plugin install git:owner/repository
alp plugin install https://gitlab.com/group/repository.git
alp plugin install git:owner/monorepo:plugins/review
alp plugin install github:owner/repository --ref main
```

Append `:relative/path` for a plugin below the repository root. `--ref` chooses the initial
branch, tag, or commit once. Updates of explicit Git sources resolve the remote's default HEAD
and ask for approval. `ls` reports the installed commit without contacting the remote.

## Managed source ownership

The [public source reference](../public-docs/plugins/reference.md#plugin-sources) owns identifier
syntax and npm prerequisites; the [publishing guide](../public-docs/plugins/publishing.md) owns distribution. The CLI resolves directory sources before
calling `installPluginSource`; see the public source reference for CLI and app path semantics.
Only the daemon reads plugin files and acquires sources.

`ManagedPluginSources` owns acquisition and offline source description. Config stores the active
directory; sources.json stores managed kind and the Git acquisition remote. The remote is needed
because authenticated clones may have a rewritten placeholder origin. Fixed owned directory layout
provides the selected subdirectory, npm package name and cleanup root. Git HEAD and the installed
npm package.json checked against package-lock.json provide the current revision. Keep the complete
npm dependency tree and lockfile after staging activation. No install selector governs updates.

The loader sees only the configured directory and never invokes npm. npm lifecycle scripts are
disabled during acquisition; manifest preparation owns required commands before validation.

List responses retain the closed `source: directory | git` enum. The optional `installation`
projection carries identity and current revision. Old npm metadata remains accepted but is no longer
emitted. Installation uses `features.pluginSourceInstallation`; reviewed preview/apply uses
`features.pluginSourceUpdates`, gated by the SDK and CLI entry. The old immediate-update request
returns update-client guidance. Basic management remains independently available.

Preview returns exact targets and expected installed identity/root/revision. Apply validates those
values, acquires the displayed artifact or commit, then rechecks state before activation. No review
session is stored in the daemon. PluginService owns activation/recovery and independent bulk results.

### Declare Git preparation

Most plugins should omit `build`. Use it only when the staged checkout must install a dependency
that Alp does not provide, generate source or assets, or perform another required preparation
step:

```json
{
  "id": "review",
  "requirements": { "paseo": ">=0.8.0" },
  "build": [
    ["npm", "ci"],
    ["npm", "run", "build"]
  ]
}
```

`build` is an optional list of argv arrays. Each array must contain at least one non-empty string;
shell command strings are rejected. Alp starts the executable directly, without a shell, from the
plugin directory in the staged checkout. It never detects lockfiles or chooses a package manager.

On install and every update, Alp resolves the exact Git revision and manifest, runs the declared
commands, then validates, compiles, and activates the candidate. It logs each argv command and its
output in the daemon log. If a command fails, the error includes its output, Alp discards the
candidate, and the existing installed and running version stays untouched. On a remote daemon, all
of this happens on the remote daemon host.

Server contributions can write to stdout and stderr with normal Node logging. Alp adds `[alp]`
entries for loading, ready, stopping, and stopped transitions. Compilation and load failures are
recorded as stderr entries before a subprocess exists. Inspect the recent in-memory
tail from the host plugin settings or with `alp plugin logs <id>`. Git preparation commands are
recorded in `$ALP_HOME/daemon.log` before a plugin exists, rather than the plugin log tail. Reload, disable, and process
failure retain the tail; removing the plugin clears it. Daemon restarts do not retain the tail, but
structured copies remain in `$ALP_HOME/daemon.log`. Plugin output can contain secrets, so do not
log credentials or tokens.

See [Plugin SDK](plugins-sdk.md) for this section.

See [Plugin surfaces](plugin-surfaces.md) for this section.

## Earlier section links

### Contribute behavior and UI

[Continue to Plugin SDK](plugins-sdk.md#contribute-behavior-and-ui).

### SDK import boundaries

[Continue to Plugin SDK](plugins-sdk.md#sdk-import-boundaries).

### Plugin icons

[Continue to Plugin SDK](plugins-sdk.md#plugin-icons).

### Lifecycle hooks

[Continue to Plugin SDK](plugins-sdk.md#lifecycle-hooks).

### Launch wrap

[Continue to Plugin SDK](plugins-sdk.md#launch-wrap).

### Send notifications

[Continue to Plugin SDK](plugins-sdk.md#send-notifications).

### Contribute a provider

[Continue to Plugin SDK](plugins-sdk.md#contribute-a-provider).

### Usage sources

[Continue to Plugin SDK](plugins-sdk.md#usage-sources).

### Replace sidebar content

[Continue to Plugin surfaces](plugin-surfaces.md#replace-sidebar-content).

### Contribute sidebar items

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-sidebar-items).

### Contribute workspace row badge items

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-workspace-row-badge-items).

### Contribute file panels

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-file-panels).

### Contribute buttons

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-buttons).

### Contribute composer items

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-composer-items).

### Contribute New workspace items

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-new-workspace-items).

### Contribute timeline items

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-timeline-items).

### Contribute client slash commands

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-client-slash-commands).

### Contribute composer attachments

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-composer-attachments).

### Contribute settings

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-settings).

### Contribute a theme

[Continue to Plugin surfaces](plugin-surfaces.md#contribute-a-theme).
