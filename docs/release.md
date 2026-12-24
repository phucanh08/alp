# Release

## Alp Desktop

Alp distributes macOS, Linux, and Windows installers through GitHub Releases in
`phucanh08/alp`. The shared workspace version and changelog identify the release.
The installers are built on the maintainer's Mac, Linux and Windows in Docker, and published by
hand, for both stable and beta. Pushing a `desktop-v*` tag starts no workflow.
Installed apps update from those releases through the manifests described under
[Update manifests](#update-manifests). See [fork identity](fork-identity.md#updates) for the
channels and for why macOS opens the release page instead of installing.

### Prepare the desktop release

1. Verify that the fetch and push URLs for the `alp` remote point exclusively to
   `phucanh08/alp`. Fetch `alp/main` and the Alp desktop tags with
   `git fetch --no-tags alp main 'refs/tags/desktop-v*:refs/tags/desktop-v*'`.
   Use `alp/main` for a first beta or direct stable release, the selected desktop beta for a
   follow-up or promotion, and the appropriate stable tag for a hotfix. Resolve
   the base to a commit. For a follow-up or hotfix, review the proposed
   cherry-picks and their prerequisites with the maintainer before applying them.
   Promote the tested beta after its soak without adding product changes.
2. Choose the next unused version against the Alp desktop releases. Get the
   maintainer's approval of the version and changelog before cutting the release.
   Draft the English and Chinese entries from the previous stable desktop release
   to the chosen source. For a first release, agree on the baseline with the
   maintainer. Follow the [changelog policy](release-changelog.md).
3. Prepare `release/desktop-vX.Y.Z` or `release/desktop-vX.Y.Z-beta.N` in a
   separate worktree. Commit the approved changelogs and use the appropriate
   `npm run release:prep:<mode>` to bump the shared version. Push the branch
   explicitly to `alp` and verify `CI` and `Desktop Packages` on that commit.
   Review the [dependency checks](#pre-release-dependency-checks) for both channels
   and the [sanity check](#pre-release-sanity-check) for stable. Use the resolved
   Alp desktop baseline for those checks.

### Build the installers

Run the build from the clean release worktree, on branch `release/<tag>` or with `<tag>` at HEAD:

```bash
npm run release:desktop:local -- run --tag desktop-vX.Y.Z          # or desktop-vX.Y.Z-beta.N
npm run release:desktop:local -- run --tag desktop-vX.Y.Z --dry-run # print the commands only
npm run release:desktop:local -- status --tag desktop-vX.Y.Z
```

`scripts/desktop-local-release.mjs` needs an Apple silicon Mac with Xcode 26 or later (the app icon
is compiled by `actool`), Docker Desktop running, and about 20 GB free. It writes everything to
`.dev/desktop-release/<tag>/` and never publishes. The channel follows the tag: `-beta.N` builds
`beta`, anything else `latest`.

| Step        | What it does                                                                                 | Disk  |
| ----------- | -------------------------------------------------------------------------------------------- | ----- |
| `preflight` | Clean tree, release commit, versions, changelog entry, Docker, Xcode, free disk              |       |
| `mac-arm64` | `npm run build:desktop` for arm64: server, app bundle, desktop main, DMG and zip             | ~5 GB |
| `mac-x64`   | electron-builder for x64 with the x64 natives swapped in                                     | ~3 GB |
| `linux`     | Linux x64 in `node:22-bookworm` (linux/amd64): AppImage, deb, rpm, tar.gz                    | ~5 GB |
| `windows`   | Windows x64 and arm64 in the same container: NSIS installers and zips                        | ~7 GB |
| `verify`    | The 20 installer names, `file` on every native in `app.asar.unpacked`, each build's manifest |       |
| `manifests` | Merges the three update manifests, writes `upload.txt` and `SHA256SUMS`                      |       |
| `notes`     | Writes `release-notes.md` from the changelog entry, as `Desktop Release` does                |       |

Each step records itself in `state.json`. When a step fails, fix the cause and run `run` again; it
continues from that step and checks the free disk the remaining steps need. Run one step with
`<step>`, again with `<step> --force`. A step clears its own output folder before it runs. The
output folder belongs to one commit; a new commit needs a new `--out`. Logs are in `logs/`. When
`linux` and `windows` are both due, one container builds both. The Windows blockmaps take about
10 minutes under emulation.

Why the build is shaped this way:

- **macOS x64 without Rosetta.** npm installs only arm64 natives on this Mac. The step fetches
  `sherpa-onnx-darwin-x64`, `@msgpackr-extract/msgpackr-extract-darwin-x64` and the server's
  `@esbuild/darwin-x64` at their lockfile version, checks the lockfile integrity, puts them in place
  of the arm64 copies, and restores them afterwards, also when the build fails or is interrupted. A
  build that was killed outright is restored at the next start, or with `restore-natives`. The app
  ships the server's esbuild (`packages/server/node_modules/@esbuild`), not the root one. node-pty
  carries its own prebuilds for every platform.
- **Linux and Windows build from a clean clone.** The container must not see the macOS
  `node_modules`, and lefthook's install script needs a git repository, so the step clones the
  release commit with `git clone --local` and copies it inside the container. Metro runs out of
  memory under emulation, so the clone gets `packages/app/dist` from the macOS arm64 build. The
  server's `tsc` needs `--max-old-space-size=5120`.
- **Windows without wine.** Docker Desktop emulates x86_64 with Rosetta, which cannot run the 32-bit
  NSIS installer, so wine crashes when electron-builder extracts the uninstaller.
  `scripts/desktop-local-release/force-uninstaller-reader.cjs` makes electron-builder read it the
  way it does on macOS. The step swaps in the Windows natives the same way as macOS x64.
- **Natives that do not match on purpose.** `verify` fails on any binary of the wrong format or
  architecture except these, which it lists as notes: esbuild packages for other platforms (esbuild
  loads the one for the running platform), node-pty's ConPTY copies for every Windows architecture,
  and the x64 `sherpa-onnx-win-x64` and `msgpackr-extract-win32-x64` in the Windows arm64 build,
  which have no arm64 package in the lockfile.
- **Unsigned macOS.** Without `CSC_LINK` the macOS builds pass `-c.mac.identity=-
-c.mac.hardenedRuntime=false -c.mac.notarize=false` and leave `ALP_DESKTOP_SMOKE` unset, because
  the packaged smoke asserts the signed-release properties.

#### Disk space

Preflight stops and prints the free space it found when the remaining steps need more. The script
never deletes anything to make room. Ask the maintainer before you free space. The usual candidates
are `docker builder prune -af`, `npm cache clean --force`, and the output folders of earlier
releases under `.dev/desktop-release/`.

### Ship the desktop release

1. After explicit approval to ship, run `npm run release:push:desktop` from the
   clean, verified release branch. The script verifies the remote and pushed
   commit and pushes only `desktop-vX.Y.Z` or `desktop-vX.Y.Z-beta.N`.
2. Create the release as a draft with the 20 installers and the three manifests together. Add
   `--prerelease` for a beta:

   ```bash
   out=.dev/desktop-release/<tag>
   gh release create <tag> --repo phucanh08/alp --verify-tag --draft [--prerelease] \
     --title "Alp <tag>" --notes-file "$out/release-notes.md" $(cat "$out/upload.txt")
   ```

   Upload only the files in `upload.txt`; the per-build `.yml` files next to the installers are
   inputs to the merge. To replace one file, use `gh release upload <tag> <file> --clobber`.

3. Check the draft against the local build:
   `npm run release:desktop:local -- check-draft --tag <tag>`. It requires the same 23 asset names,
   each GitHub `digest` equal to the local sha256, the prerelease flag of the channel, and the
   manifests to match the draft's asset names and sizes.
4. Publish. Stable is marked latest, beta stays a prerelease:

   ```bash
   gh release edit <tag> --repo phucanh08/alp --draft=false --latest                   # stable
   gh release edit <tag> --repo phucanh08/alp --draft=false --prerelease --latest=false # beta
   ```

5. Run **Check** in an installed app on the previous version of the channel and confirm it finds the
   new version. Reconcile the shipped version and changelogs into `alp/main` through a PR using
   `npm run release:reconcile -- --ref refs/tags/<desktop-tag>`. Remove the release branch and the
   output folder once the PR merges and the release is verified.

### Update manifests

An installed app downloads and installs a release only through its manifests. Without them, older apps
show "no update", and apps since 0.23.0-beta.2 can only report the version and open its release
page. electron-builder writes them for every build because
`electron-builder.yml` has a `publish:` target, even with `--publish never`. It names them after
the channel only when told, so every build passes `-c.publish.channel=beta` (or `latest`); without
it a beta version still writes `latest*.yml`:

| Release | Manifests                                          |
| ------- | -------------------------------------------------- |
| Stable  | `latest-mac.yml`, `latest-linux.yml`, `latest.yml` |
| Beta    | `beta-mac.yml`, `beta-linux.yml`, `beta.yml`       |

Every build also writes `app-update.yml` into the app. Each macOS build (arm64, x64) writes its own
`<channel>-mac.yml`, so the two must be merged. `scripts/desktop-release-manifests.mjs` does that and
refuses to continue unless every manifest has the tag's version, the right channel name, and files
that exist with the size and sha512 the manifest states:

- `verify --version <v> --assets <dir> <manifest>...` checks a build's manifest against its own
  installers.
- `assemble --tag <tag> --out <dir> --mac-arm64 … --mac-x64 … --linux … --windows …` merges and
  validates the three release manifests. With `--assets <dir>` it checks the local installers;
  with `--release-assets <file>` it checks the draft's asset names and sizes.

The local build runs both: `verify` after each build, `assemble` in its `manifests` step and again
in `check-draft`.

### Build on GitHub Actions instead

`Desktop Release` still builds and publishes an Alp desktop tag when dispatched. Use it when the
local build cannot run. It builds every platform on Actions runners, creates the draft, uploads the
manifests, and ends the draft only when all three are on the release:

```bash
gh workflow run desktop-release.yml --repo phucanh08/alp --ref main -f tag=<tag>
```

Dispatch with `-f publish=false` and `-f checkout_ref=release/<tag>` to rehearse the installers as
workflow artifacts without a release; add `-f platform=macos|linux|windows` to build one platform.
Publishing always builds every platform.

## Paseo full-product release reference

The sections below describe the inherited multi-channel Paseo release process and
serve as reference for shared changelog, versioning, and preparation conventions.
The Alp release skills use [Alp Desktop](#alp-desktop).

## Two steps

A release has two steps. The agent runs Preparation before approval, and the user authorizes Ship.

### Preparation

Preparation is reversible and runs on the release branch before the user authorizes shipping.

1. Resolve the [release base](#release-base-and-source) and get the [release inventory](#release-inventory) approved when one applies.
2. Classify the diff from the previous stable release to the release source as patch or minor, then show the target version and rationale to the user.
3. Draft `CHANGELOG.md` and `CHANGELOG.zh-CN.md`, show the draft to the user, and wait for approval.
4. Run the [pre-release sanity check](#pre-release-sanity-check) for stable releases, and report any findings to the user.
5. Commit the approved changelog and any requested ACP update, then run `npm run format`, `npm run lint`, and `npm run typecheck`.
6. Run `npm run release:prep:<mode>` to create the `chore(release): cut <version>` commit without a tag.
7. Push `release/vX.Y.Z` or `release/vX.Y.Z-beta.N`.
8. Right after the push, open the unmerged [reconcile `main`](#reconcile-main) PR from `reconcile/vX.Y.Z` or `reconcile/vX.Y.Z-beta.N`, so its CI runs in parallel with the release branch's `CI` and `Desktop Packages`. Do not merge it during Preparation.
9. Wait for `CI` and `Desktop Packages` on the release branch to pass (never wait on `main` CI), and run the [pre-release dependency checks](#pre-release-dependency-checks) on the release commit. Because `release:prep:<mode>` updates `package-lock.json`, `CI`'s `quality` job verifies `nix/npm-deps.hash` on `release/**` branches and prints the exact `printf '%s\n' '<hash>' > nix/npm-deps.hash` command if stale.

### Ship

Ship starts after the user says "go ahead". All tag-triggered GitHub Actions workflows and EAS workflows build from the checked-out tag commit with local workspace packages, so none of them install `@alp/*` from the public npm registry.

1. Run `npm run release:push` first to verify the clean release branch and push `vX.Y.Z` or `vX.Y.Z-beta.N`. Pushing the tag takes a few seconds and starts `NPM Release` (stable tags only), `Desktop Release`, `Android APK Release`, `Docker`, `Release Notes Sync`, and (for stable tags) `Deploy App` on GitHub Actions, plus `Release Mobile` (stable tags only) on EAS. (`Deploy Website` runs later on the `release: published` event when `Desktop Release` publishes the stable GitHub Release.)
2. Watch `NPM Release`. It publishes the seven `@alp/*` packages through Trusted Publishing and checks npm visibility after publishing all packages.
3. Check the green [reconcile `main`](#reconcile-main) PR against the pushed tag, then merge it right after `npm run release:push` finishes, in parallel with npm publication and the release builds. Wait for its checks only if the tag check produced changes.
4. Create the release heartbeat immediately with `create_heartbeat` to track every ship step to completion.

### Sync gates

Wait until every gate below passes before deleting the remote release branch or reporting the release as shipped:

- All seven `@alp/*` npm packages are visible on `latest` (stable). A beta publishes no npm packages.
- All tag-triggered GitHub Actions workflows are green (`NPM Release`, `Desktop Release`, `Android APK Release`, `Docker`, `Release Notes Sync`, and `Deploy App` for stable), and `Deploy Website` ran after stable publication.
- The GitHub Release is published and non-draft (marked prerelease for beta) with the synced changelog body, all macOS, Linux, and Windows assets, the Android APK asset, and all three channel manifests (`latest-mac.yml`, `latest-linux.yml`, `latest.yml` for stable; `beta-mac.yml`, `beta-linux.yml`, `beta.yml` for beta).
- For stable releases, EAS `Release Mobile` is green with all six build, distribution, screenshot, and review-submission jobs. Beta tags do not launch EAS iOS builds (`Release iOS Beta` is retired; early iOS builds ship through Nightly).
- The reconcile PR is merged into `main`.

Once all sync gates pass, delete the remote release branch (`git push origin --delete release/vX.Y.Z` or `release/vX.Y.Z-beta.N`), delete the heartbeat, and report the release as shipped.

Rules that apply to both steps:

- Last-minute changes always need approval. Every time.
- No code changes bundled into the changelog commit or the release commit. Code shims live in their own commit, reviewed on their own merits.
- A sanity-check finding is information, not a directive. The agent surfaces it; the user decides.
- Invoking a release skill is intent to start the flow, not blanket authorization to publish.
- An approval the user already gave covers what it names, such as an explicit PR selection or authorization to release autonomously. Do not ask for it again.
- If the user asks for a release preview, show the prospective changelog/release contents and answer questions, but do not commit, tag, publish, or run release commands until they explicitly authorize the release.

## npm Trusted Publishing setup

Before the first release using this workflow, configure each of `@alp/highlight`, `@alp/relay`, `@alp/protocol`, `@alp/client`, `@alp/plugin`, `@alp/server`, and `@alp/cli` on npmjs.com:

1. Add a GitHub Actions trusted publisher with organization `getpaseo`, repository `alp`, and workflow filename `npm-release.yml`.
2. Enable **Allow npm dist-tag** for the publisher.
3. Set publishing access to **Require two-factor authentication and disallow tokens**.
4. Publish within two days of adding the publisher, or recreate it before the first publish.

The tag push starts `NPM Release`. Rerun the failed workflow from GitHub Actions if publication fails. npm generates provenance for successful trusted publishes.

For manual Desktop or Android release runs, select the release tag as the workflow ref. The checked-out commit must match the workflow commit for the GitHub attestation. The Android attestation records the workflow that requested and downloaded the EAS build; it does not independently attest the EAS builder.

### Test Trusted Publishing with a canary

In GitHub Actions, open **NPM Release** and select **Run workflow** on `main`.
Choose `@alp/highlight` or `all`, then run the workflow. The default suffix uses the run ID and attempt.
Set `dry_run` to preview publication without publishing. For a live run, verify provenance on npmjs.com.

To clean up, run `npm dist-tag rm <pkg> canary` for each published package.
Check [npm's unpublish policy](https://docs.npmjs.com/policies/unpublish/) before running `npm unpublish <pkg>@<version>`.
If npm does not permit removal, run `npm deprecate <pkg>@<version> "Canary test"` instead.

## Main stays open

Merge normal PRs into `main` at any time, including while a beta soaks or a release is being
finalized. Each release builds in a short-lived release workspace, and its published tag records
the shipped source.

## Choosing a path

The user decides when the changes on `main` warrant a release and how much risk it takes:

1. **Direct stable release** for a low-risk batch of polish and bug fixes. Stable desktop updates
   start with a 5% canary and ramp over 18 hours (see [Staged rollout](release-rollout.md#staged-rollout-stable-channel)), and store
   review often takes about a day, with no guaranteed timing.
2. **[Nightly](#nightly)**, the way testers get changes early. It publishes `main` to desktop,
   npm, Android APK, and iOS TestFlight each night `main` has changed, with no release decision.
3. **Beta flow**, only when you need a manual prerelease desktop or Android APK build before
   promoting to Stable. Nightly replaced Beta for desktop, npm, and iOS TestFlight.

A beta follows these defaults, which the user can explicitly override:

- Soak a beta at least 24 hours before promotion. Soak longer for risky or breaking changes, or
  while feedback is open. Changes added in a later beta get their own soak; earlier soak time does
  not count for them.
- A follow-up beta carries regressions, fixes, and polish for what that beta delivers. Unrelated
  work on `main` and pre-existing bugs wait for a later release unless the user explicitly selects
  them.
- Promotion ships the tested beta's product content unchanged and does not pull from `main`.
  Adding a product change needs the user's explicit selection and a new beta, which soaks again.
- During a soak, ship urgent stable regressions and compatibility or provider model updates as a
  [stable hotfix](#release-base-and-source) from the latest stable tag. The beta keeps its own
  pace.

npm dist-tags are independent pointers:

- A stable release publishes to `latest`.
- A Nightly publishes to `nightly`.
- `beta` stays at the last beta it pointed to. `NPM Release` skips beta tags, and stable releases
  no longer move it. `public-docs/installation.md` documents the Stable and Nightly release tracks.

## Release base and source

The release base is the tag or commit a release workspace starts from. The release source is the
base plus any approved cherry-picks, and every source, diff, and CI check uses it.

| Release                                                  | Base                                                         | Changes on top               |
| -------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| Starting release: first beta of a line, or direct stable | `origin/main`, captured once                                 | None                         |
| Follow-up beta                                           | The selected published beta tag, normally the series' latest | Approved commits from `main` |
| Promotion                                                | The beta tag being promoted                                  | None by default              |
| Stable hotfix                                            | The latest appropriate stable tag                            | Approved commits from `main` |

An explicit user instruction can select another base.

1. Fetch `origin` with tags and resolve the base to one commit.
2. Create the release workspace through Alp MCP on a new branch from the base, named
   `release/vX.Y.Z` or `release/vX.Y.Z-beta.N` for the version being cut. `release:push` refuses
   `main` and any branch outside `release/*`.
3. Cherry-pick the approved commits in their `main` order with `git cherry-pick -x`, so each
   commit records the `main` commit it came from. Include the prerequisites the inventory listed.
   Resolve conflicts within the approved changes and report how. A resolution that needs new
   behavior is a scope addition: surface it for selection.
4. Commit the approved `CHANGELOG.md`, `CHANGELOG.zh-CN.md`, and any explicitly requested ACP
   catalog update on the release branch. Run `npm run format`, `npm run lint`, and
   `npm run typecheck`, then run `npm run release:prep:<mode>`. This checks the packages, bumps all
   workspace versions, generates stable F-Droid changelogs, updates `package-lock.json`, and creates
   `chore(release): cut <version>` without a tag.
5. Push the release branch (`git push -u origin HEAD`). Pushing any `release/**` branch triggers
   `CI` (all 21 jobs) and `Desktop Packages` (Linux user-namespace smoke) in their own concurrency
   groups, isolated from `main` traffic. Never wait on `main` CI, because `main` runs queue behind
   each other and a newer merge replaces the pending one.
   Open the [reconcile `main`](#reconcile-main) PR now so its CI runs in parallel with these two.
   Wait for both runs on the release branch commit to pass before shipping.
   Complete the [pre-release dependency checks](#pre-release-dependency-checks) on that commit.
   Pushing a `release/**` branch without a `v*` tag triggers no publish workflows.
6. After go-ahead, push the tag first with `npm run release:push` so remote builds start right away.
   Because the release branch is already pushed at `HEAD`, no second branch CI run starts, and only
   the tag release workflows run.
7. After `npm run release:push` finishes, merge the green [reconcile `main`](#reconcile-main) PR and create the release heartbeat. Watch `NPM Release` alongside the other release workflows.

When a release starts from an older tag, check for the npm workflow before pushing the release tag:

```bash
git cat-file -e HEAD:.github/workflows/npm-release.yml
```

If the check fails, cherry-pick the release publishing tooling from `main` onto the release branch before preparation and CI. The release tag must include the workflow and package repository metadata.

A stable hotfix can take the version a patch beta line would promote to, such as `0.13.3`
shipping while `0.13.3-beta.2` soaks. Never republish or reuse a shipped version. Continue the line
as the next unused patch beta, `0.13.4-beta.1`, from the tested beta tag. No `version:all:*` mode
computes that from a prerelease, so run `npm run release:check`, bump with
`npm version 0.13.4-beta.1 --include-workspace-root --no-git-tag-version && git commit -m "chore(release): cut 0.13.4-beta.1"`,
push the release branch for `CI` and `Desktop Packages`, and complete the
[pre-release dependency checks](#pre-release-dependency-checks) before shipping with
`npm run release:push`.
Record the tested beta tag as its source so its soak still counts for the unchanged content.

## Release inventory

When the user asks for a follow-up beta or a promotion, list what `main` has that the base does
not, then get the batch approved. There is no release label or queue.

1. Find the commits on `origin/main` whose patches are not in the base tag:

   ```bash
   git log --cherry-pick --right-only --no-merges --format='%h %s' <base-tag>...origin/main
   ```

   Patch equivalence recognizes commits already cherry-picked into the tag, so trust the tag
   content over PR state or branch names.

2. Present a short include/defer list. Link each PR and give one plain reason. List separately the
   prerequisites an included PR depends on and anything that adds scope beyond what the beta
   delivers. For each fix that shipped in a stable hotfix after the beta's base, confirm the beta
   preserves its behavior, directly or through a superseding change. List the missing ones for
   explicit selection; adding one to a promotion needs a new beta.
3. Wait for the user to approve the batch, unless an explicit selection or autonomous
   authorization they already gave covers it.

For a promotion, every item defaults to defer.

## Reconcile main

Open the reconcile PR during Preparation, right after pushing `release/vX.Y.Z` or `release/vX.Y.Z-beta.N`. Its CI takes about 30 minutes and npm publication takes about 5, so opening it at Ship would leave Ship waiting on CI. An unmerged PR changes nothing on `main`. Reconcile reads only the release branch commit, so it does not wait for the release branch's `CI` or `Desktop Packages`:

```bash
git fetch origin
git checkout -b reconcile/vX.Y.Z origin/main
npm run release:reconcile -- --ref origin/release/vX.Y.Z
```

Use `release/vX.Y.Z-beta.N` and `reconcile/vX.Y.Z-beta.N` for a beta. `--tag vX.Y.Z` reads a published tag instead, for a release that is already tagged.

`scripts/reconcile-release.mjs` updates the working tree without cherry-picking stale lockfile
hunks from the release base:

- Copies the release branch's `CHANGELOG.md` and `CHANGELOG.zh-CN.md` entries verbatim. A beta or promotion
  entry replaces the series beta entry on `main`. A stable hotfix on an older line is placed below
  any newer entries.
- Copies the generated F-Droid changelog files from the release branch for stable releases.
- Updates every `package.json` version and regenerates `package-lock.json` on top of current `main`
  only when the shipped version is newer than `main`'s version.
- Leaves unshipped work on `main` untouched and makes no claims about unshipped work in the
  changelog entry.

Commit and open the PR into `main`, but do not merge it during Preparation:

- If the release is cancelled, close the PR. `main` is untouched.
- If the release branch changes during Preparation, re-run `npm run release:reconcile -- --ref origin/release/vX.Y.Z` on the same branch and push to the same PR.
- At Ship, right after `npm run release:push` pushes the tag, run `npm run release:reconcile -- --tag vX.Y.Z` on the reconcile branch. A clean `git status` means the PR already matches the tag, so merge it in parallel with `NPM Release` and the tag builds. If it shows changes, push them and wait for the PR checks before merging.

Delete the remote release branch
(`git push origin --delete release/vX.Y.Z` or `release/vX.Y.Z-beta.N`) only after the reconcile PR
merges and every [sync gate](#sync-gates) passes. The tag is the record of shipped source, and
Alp maintains no release track besides `main`.

## ACP catalog updates

ACP catalog work enters a release through an explicit user request:

- **Check ACP drift** — run `npm run acp:version-drift:check`. When drift exists,
  run `npm run acp:version-drift:update`, verify the catalog, and include the
  update in the local release-preparation commits.
- **Update ACP** — run `npm run acp:version-drift:update`, verify the catalog, and
  include the update in the local release-preparation commits.

The release authorization covers the requested ACP commit. It ships in the same
release push as the changelog and version commit.

## Release version decision

Every fresh release starts by classifying the full diff from the previous
stable to the resolved release source. The highest-impact change determines the
version:

- **Minor** — a user would experience the release as a significant upgrade. This
  includes substantial new workflows, providers, forges, platforms, integrations,
  or meaningful expansions of existing capabilities. Foundational internal work
  also qualifies when it materially changes reliability, performance,
  compatibility, deployment, or operation; diff size alone does not.
- **Patch** — fixes, polish, small enhancements, and reliability or performance
  improvements within existing capabilities. Follow-up corrections to a minor
  release are patches.

The release agent selects patch or minor during preparation and presents the
target version with the changelog for approval. Agents never select a major
version autonomously. A major release requires an explicit user instruction and
approval; Alp remains on major version zero until that deliberate decision.

Version bumps are never used to retry a failed build. Retry the existing version
as described in **Fixing a failed release build**.

## Standard release (stable)

Before preparing a stable release on `release/vX.Y.Z`:

- Commit the approved `CHANGELOG.md`, `CHANGELOG.zh-CN.md`, and any requested ACP update.
- Run `npm run format`, `npm run lint`, and `npm run typecheck`, commit any resulting changes, and
  confirm the working tree is clean.
- Do not use a release command as a substitute for checking whether the current commit is ready.

```bash
# 1. Preparation (reversible): run checks and commit the version bump without tagging.
npm run release:prep:patch
# or:
npm run release:prep:minor

# 2. Push the release branch, then open the reconcile/vX.Y.Z PR into main (do not merge it).
git push -u origin HEAD
# Wait for CI + Desktop Packages on this commit and complete the pre-release dependency checks.

# 3. After go-ahead and green release-branch checks: push the tag first to start builds.
npm run release:push

# 4. Merge the green reconcile/vX.Y.Z PR and create the release heartbeat.
# Watch NPM Release and the other tag workflows.
```

`scripts/push-current-release-tag.mjs` refuses non-`release/*` branches, checks that `HEAD` matches `origin/release/*`, tags `HEAD` with `vX.Y.Z`, and pushes the tag. Because `HEAD` is already on the pushed release branch, no second branch CI run starts.

`scripts/publish-release-packages.mjs` publishes the seven `@alp/*` packages in dependency-wave order:

1. Wave 1: `@alp/highlight`, `@alp/relay`, and `@alp/protocol` (no `@alp/*` dependencies).
2. Wave 2: `@alp/client` (depends on `@alp/protocol` and `@alp/relay`).
3. Wave 3: `@alp/plugin` (depends on `@alp/client` and `@alp/protocol`).
4. Wave 4: `@alp/server` (depends on `@alp/client`, `@alp/highlight`, `@alp/plugin`, `@alp/protocol`, and `@alp/relay`).
5. Wave 5: `@alp/cli` (depends on `@alp/client`, `@alp/protocol`, and `@alp/server`).

After publishing all packages, the script checks their direct version endpoints in parallel for up to 20 minutes. This avoids stale packument caches delaying the publish wave.

The tag push triggers `NPM Release`, `Desktop Release`, `Android APK Release`, `Docker`, `Release Notes Sync`, and `Deploy App` (`app.paseo.sh`, stable tags only) on GitHub Actions. `Desktop Release` and `Release Notes Sync` create the GitHub Release as a draft while builds and release-note sync run. `Deploy Website` triggers later on `release: published` when `Desktop Release` publishes the non-draft stable GitHub Release. EAS picks up the same tag through the EAS GitHub app and starts `Release Mobile` (iOS and Android store builds) in parallel, with no mobile-release workflow under `.github/workflows`. None of these workflows install `@alp/*` from the public npm registry because all of them build from the checked-out tag commit and workspace packages.

Confirm that `npm view @alp/cli dist-tags` shows `latest` at the shipped version before considering the stable release complete.

The Docker workflow builds images from the checked-out source tree on `main` as non-publishing checks (a running check finishes, and a newer merge replaces the pending one). Stable `vX.Y.Z` tag pushes publish `ghcr.io/<owner>/alp:X.Y.Z` and `ghcr.io/<owner>/alp:latest`; beta `vX.Y.Z-beta.N` tag pushes publish only `ghcr.io/<owner>/alp:X.Y.Z-beta.N` and never move `latest`.

The production relay is the Elixir service in [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay), with its own deployment process. Alp releases and pushes to this repository do not deploy it. The Cloudflare relay code and workflow in this repository are legacy and are not used in production.

**Stable means stable.** If the user says "stable" or "ship stable", do not ask whether they want a beta first. They picked stable; treat it as a direct stable release. Only run the beta flow when the user explicitly says "beta".

## Manual step-by-step

```bash
npm run typecheck            # Verify the exact commit you intend to release
npm run release:check        # Typecheck, build, dry-run pack
# Run exactly one approved version command (commits without tagging):
npm run version:all:patch
npm run version:all:minor
git push -u origin HEAD      # Trigger CI + Desktop Packages on release/vX.Y.Z
# Open the reconcile/vX.Y.Z PR into main now (do not merge it).
# Wait for CI and Desktop Packages and complete the pre-release dependency checks.
# After go-ahead:
npm run release:push         # Create tag vX.Y.Z on HEAD and push (starts release builds)
# In parallel right after release:push:
# Merge the green reconcile/vX.Y.Z PR and create the release heartbeat.
```

## Nightly

`.github/workflows/nightly.yml` builds `main` at 22:00 UTC (05:00 `Asia/Ho_Chi_Minh`) and publishes it for desktop, npm,
Android APK, and iOS TestFlight. `scripts/nightly-release.mjs` makes every decision (version, notes,
which build is newest, what to delete); the workflow only moves files.

- **Off until enabled.** The cron runs only when the repository variable `NIGHTLY_PUBLISH` is
  `true`. A manual run defaults to `dry_run`, which plans the Nightly and writes its notes to the
  run summary without building or publishing.
- **Skips unchanged days.** When the newest Nightly that reached a platform already has `main`'s
  commit, the run publishes nothing. If an earlier iOS Nightly is still recorded under
  `pendingPlatforms.ios`, a quiet-day run still checks App Store Connect (`check_only=true`) and
  backfills newly approved builds without building. A Nightly that failed on every platform does not
  count: the next run builds again under a new version.
- **Version.** The next Stable patch plus `-nightly.YYYYMMDD.N`, for example
  `0.21.5-nightly.20261215.1`. It sorts after the Stable it follows and before the next Stable.
  `N` increases when a second build runs on the same UTC day.
- **One prerelease per Nightly.** Each Nightly publishes to its own GitHub prerelease tagged
  `v<version>` (for example `v0.21.5-nightly.20261215.1`), pointing at the exact Nightly commit.
  Every `v*` tag-triggered release workflow excludes `!v*-nightly.*` (matching `Release Mobile`),
  so creating the Nightly tag starts no production release workflows.
  Web and desktop Nightly exports declare the Nightly version with no native build numbers.
  Mobile Nightlies derive their native build numbers from the Nightly version; see
  [Version codes](android.md#version-codes).
  Desktop builds from before Nightly ignore `v*-nightly.*` because `electron-updater` skips
  prerelease channels other than `alpha` and `beta`. Current desktop builds read per-Nightly
  `nightly*.yml` manifests through `electron-updater`'s standard GitHub provider.
- **Record.** `nightly.json` on each Nightly release carries forward the history of Nightlies with
  each build's commit, the Stable it follows, its notes, `publishedAt`, and per-platform
  availability (including npm and iOS TestFlight state that lives outside GitHub Releases).
- **Notes.** Each Nightly lists the pull requests since the previous published Nightly and since
  the Stable it follows. A pull request cherry-picked onto the Stable line matches by PR number, so
  it is not listed as new. "First in Nightly" is the first time a platform offered a Nightly with
  that pull request.
- **Atomic Electron / non-blocking extras.** `nightly.yml` stages each Nightly as a draft release
  and runs `Desktop Release` (macOS, Windows, Linux), `gpui-macos`, `gpui-linux`, `NPM Release`,
  `Android APK Release` (Nightly mode), and EAS `Nightly iOS` (`packages/app/.eas/workflows/nightly-ios.yml`)
  in parallel. The draft promotes to a published prerelease only when all three Electron desktop
  platforms (`macos`, `windows`, `linux`) and their `nightly*.yml` manifests are present — so
  `electron-updater` never hits a 404 on a partial release. If an Electron platform fails, the
  release stays a draft and existing testers stay on the previous Nightly. Failures in GPUI,
  Android, iOS, or npm never block Electron publication. npm publishes under the `nightly` dist-tag.
- **Android Nightly.** `android-apk-release.yml` runs in Nightly mode when `nightly_version` is
  set: it skips `ensure-release`, stamps `PASEO_NIGHTLY_VERSION` and `PASEO_NIGHTLY_COMMIT` into
  the `nightly-apk` EAS profile (`PASEO_ANDROID_NIGHTLY=1`, package ID `sh.paseo.nightly`, app name
  **Paseo Nightly**, Firebase config secret `GOOGLE_SERVICES_FILE_NIGHTLY`), attests the APK, and
  uploads it as a workflow artifact. `scripts/nightly-publish.mjs` attaches
  `Alp-<version>-android.apk` and `SHA256SUMS-<version>-android.txt` to that Nightly's
  `v<version>` release. Because the package ID is `sh.paseo.nightly`, Android testers run it
  side-by-side with Stable `sh.paseo`.
- **iOS Nightly.** `packages/app/.eas/workflows/nightly-ios.yml` triggers on `workflow_dispatch`
  only and never submits to App Store review. It builds under `nightly-ios` (`PASEO_IOS_NIGHTLY=1`,
  bundle ID `sh.paseo`) with pinned marketing version `0.999.0` and build number `YYYYMMDDNN`, and
  distributes to the existing `Paseo Beta` external TestFlight group with deterministic "What to
  Test" notes (`renderTestFlightChangelog`). `packages/app/fastlane/ios_review.rb` inspects review
  state before and after submission (`check_nightly_review`, `distribute_existing_nightly_build`,
  and `verify_nightly_beta_state`):
  - If a retry targets a build number already uploaded to App Store Connect as `PROCESSING` or
    `VALID` (not yet submitted), `nightly-ios.yml` skips rebuilding, waits for processing (up to
    60 minutes), and distributes that existing build to `Paseo Beta` instead of hitting
    `ITMS-90189`. Because `retry_version` checks out the Nightly's recorded commit, builds uploaded
    from commits predating `distribute_existing_nightly_build` still run the old preflight and
    should recover by planning a new Nightly (or running `distribute_existing_nightly_build` from
    `main`).
  - Builds approved immediately are recorded under `platforms.ios`.
  - Builds queued for Beta App Review are recorded under `pendingPlatforms.ios`, which counts as
    zero exposure on the website, notes, and retries until a later run backfills approval (or clears
    rejected/expired builds).
  - If a `0.999.0` build stays stuck in `WAITING_FOR_REVIEW`, run `nightly-ios.yml` manually with
    `replace_pending_review=true` to expire it before building a replacement.
  - `ios_review.rb` keeps `0.999.0` visible in `ios-review-status.yml` (`recent_ios_builds`
    defaults `exclude_nightly: false`). At the same time, `find_ios_builds` filters out
    `NIGHTLY_RESERVED_VERSION_PATTERN` (`*.999.*`), `wait_for_valid_build` and `submit_review`
    refuse Nightly versions, and `native-release-version.js` reserves minor `999`, so no iOS
    Nightly binary can ever be submitted to App Store review.
- **Provenance.** The desktop and Android build runs attest their files, and npm attaches provenance
  to the packages. Both name the commit of the run that built them. Each build run fails when its
  commit is not the Nightly's commit. The run plans from `main`'s head, not the older commit a
  scheduled run was queued at, so only a merge in the minute or two between planning and dispatch
  fails that night's builds. The next run includes the commit.
- **Retry.** Run the workflow with `retry_version` to finish missing platforms for a recorded
  Nightly (either completing a draft or attaching missing optional platforms to an already-published
  Nightly). Already-staged or published platforms are skipped. A retry reuses desktop and Android
  artifacts while GitHub retains them (7 days); otherwise it rebuilds while `main` is still at the
  Nightly's commit.
- **Linux AppImage.** Because each Nightly has its own GitHub release, Nightly Linux builds the
  same unversioned `Alp-x86_64.AppImage` as Stable so `electron-updater` replaces it in place and
  preserves desktop shortcuts and `~/.local/bin/alp` symlinks.
- **Pruning.** After publishing a new Nightly, `scripts/nightly-publish.mjs` deletes stale older
  Nightly drafts and prunes published Nightly releases beyond the newest **5** using
  `gh release delete <tag> --yes --cleanup-tag` (removing both the release and the git tag). This
  keeps at least 5 of the 10 slots in GitHub's `releases.atom` feed open for Stable and legacy Beta
  updaters.
- **Update mode.** A Nightly skips the staged rollout and the 24-hour cooldown. The user's
  Automatic updates setting still decides whether it downloads and installs.
- **GPUI Native (experimental).** `gpui-macos` (macOS arm64, Developer ID signed and notarized) and
  `gpui-linux` (Ubuntu 24.04 x64) build in parallel inside `.github/workflows/nightly.yml` from the
  exact Nightly commit. Successful builds are staged and uploaded into the same `v<version>` Nightly
  prerelease as `Alp-GPUI-NATIVE-EXPERIMENTAL-macOS-arm64-<version>.dmg`,
  `Alp-GPUI-NATIVE-EXPERIMENTAL-Linux-x64-<version>.tar.gz`, and
  `Alp-GPUI-NATIVE-EXPERIMENTAL-SHA256SUMS-<version>.txt`. An unsigned macOS build or failed GPUI
  job never blocks Electron publication.

### Morning Stable decision

The morning Stable release pass weighs Nightly exposure and verification before proposing a release candidate:

- **Evidence per change.** Read `nightly.json` on the newest published `v*-nightly.*` release to see when testers on each affected platform first received a user-facing change (`platforms.<platform>.availableAt`). Pair that timeline with significant follow-up changes since then, relevant user reports, QA, and dogfooding, and mark missing evidence `unknown`.
- **Exposure window.** Treat roughly two to three days of Nightly exposure on affected platforms as useful evidence for a product change, and explain any reason to ship earlier or wait longer. Reassess a behavior whenever a significant follow-up change lands.
- **Availability limits.** A pending TestFlight build (`pendingPlatforms.ios`) counts as zero iOS exposure, and build availability alone does not prove anyone used the change.
- **Bug fixes.** Judge bug fixes by risk and test coverage. A fix can ship to Stable without waiting for a Nightly soak.
- **Candidate and approval.** Choose the changes to ship first, then cut Stable from the right commit by cherry-picking or reverting as needed. Draft changelog notes strictly for the chosen Stable candidate. Existing Ship approval and the [Stable staged rollout](#staged-rollout-stable-channel) stay unchanged.

## Beta flow

```bash
# 1. Preparation (reversible) on release/vX.Y.Z-beta.N:
npm run release:prep:beta:patch  # Start the next patch beta line
# or:
npm run release:prep:beta:minor  # Start the next minor beta line
# or for follow-up betas:
npm run release:prep:beta:next   # Cut X.Y.Z-beta.2, beta.3, ...

# 2. Push the release branch and open the reconcile/vX.Y.Z-beta.N PR into main (do not merge it):
git push -u origin HEAD
# Wait for CI + Desktop Packages to pass and complete the pre-release dependency checks.

# 3. After go-ahead, push the tag, merge the reconcile PR, and create the heartbeat:
npm run release:push

# Later, after soak, promote on release/vX.Y.Z:
npm run release:prep:promote
git push -u origin HEAD
# Open the reconcile/vX.Y.Z PR into main (do not merge it).
# Wait for CI + Desktop Packages and complete the pre-release dependency checks.
# After go-ahead:
npm run release:push
# Merge the green reconcile/vX.Y.Z PR and create the release heartbeat in parallel.
```

- Beta tags are published GitHub prereleases like `v0.1.41-beta.1`
- Betas publish no npm packages. `NPM Release` skips beta tags.
- The user-facing Stable and Nightly instructions, including the public TestFlight join link for the `Paseo Beta` group, live in `public-docs/installation.md` and its `zh-CN` pair. Update them when a release track is added or removed.
- Betas publish desktop assets and APKs for testing without submitting mobile builds to production stores. Manual `Release iOS Beta` (`release-ios-beta.yml`) is retired, so beta tags no longer launch EAS iOS builds.
- `release:prep:promote` + `release:ship` creates a fresh stable tag like `v0.1.41`; the final release never reuses the beta tag
- Desktop assets now come from the Electron package at `packages/desktop`
- Require the Linux artifact CI checks with both restricted and usable user namespaces to pass before publication; see [packaged desktop smoke](testing.md#packaged-desktop-smoke). Keep the installed-package and AppImage checks together.
- Betas still publish desktop assets with `beta*.yml` manifests. Desktop builds from before Nightly that are set to Beta read them. Without those manifests a beta prerelease would make those installs fail their update check. Current desktop builds read a stored Beta preference as Stable.
- **A beta series has one changelog entry.** Each beta folds into it and renames its heading to the new `## X.Y.Z-beta.N`, which `Release Notes Sync` mirrors into that prerelease body. Promotion renames it to the stable heading. See the Changelog policy section.

Use the beta path when you need to:

- smoke a build yourself before promoting it to everyone
- test a build manually in a Linux or Windows VM
- send a build to a user who is hitting a specific problem
- iterate on `beta.1`, `beta.2`, `beta.3`, and so on before deciding to ship broadly

See [Desktop release rollout](release-rollout.md) for this section.

## Mobile builds (EAS)

iOS and Android store builds are not in `.github/workflows`. They are triggered by the EAS GitHub app the moment the `v*` tag is pushed:

- **Android (Play Store)** — EAS builds with profile `production` and auto-submits to the Play Store via `eas submit` (EAS-managed credentials). A Fastlane lane then replaces the store screenshots.
- **iOS (TestFlight + App Store)** — EAS builds with profile `production`, uploads once through a `testflight` job, distributes the build to the `Paseo Beta` external group with Beta App Review submission, and a Fastlane lane uploads the store screenshots and submits that same build for App Store review. When an earlier iOS version is already in Apple's review or release queue (`WAITING_FOR_REVIEW`, `IN_REVIEW`, `PENDING_APPLE_RELEASE`, `PENDING_DEVELOPER_RELEASE`, `PROCESSING_FOR_DISTRIBUTION`, `WAITING_FOR_EXPORT_COMPLIANCE`, or `ACCEPTED`), `submit_review` leaves it untouched, logs `IOS_REVIEW_SKIPPED` with the in-review version and the waiting TestFlight build, and exits `0` so `Release Mobile` stays green.
- **Android APK (GitHub Release asset)** — separate, via `.github/workflows/android-apk-release.yml`. This is the only Android-related workflow that lives in this repo.

EAS uses the local app version source: `packages/app/app.config.js` derives native version codes and build numbers from the package version (see [Version codes](android.md#version-codes)). Rebuilding the same tag produces the same native build number; if a store has already accepted a binary and you need a different binary, cut the next beta or patch instead of relying on EAS remote auto-increment.

Stable tags run `Release Mobile`. `Nightly iOS` (`nightly-ios.yml`) runs only on `workflow_dispatch` from `nightly.yml` and never submits to App Store review. Manual `Release iOS Beta` (`release-ios-beta.yml`) is retired. Both `Release Mobile` and `Nightly iOS` distribute to the persistent `Paseo Beta` external group and submit for Beta App Review, so TestFlight testers receive both Nightlies and stable releases. Testers, the group, and required TestFlight test information are managed once in App Store Connect.

Stable iOS releases use one binary for two Apple review paths: Beta App Review for external TestFlight distribution and App Store review. [Apple says](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers) the first submitted build requires a full TestFlight review; later builds for the same version might not. Do not assume a stable patch skips review.

There is no mobile-release workflow under `.github/workflows`. The EAS GitHub app reads the workflows under `packages/app/.eas/workflows` and handles tag triggering directly.

### Store screenshots

Each stable release publishes the screenshots committed under `assets/store-screenshots/output/` (see [its README](../assets/store-screenshots/README.md) for how they are made). To change the store screenshots, re-render and commit them before you tag.

- **App Store:** `submit_review` uploads `output/apple/` and `output/apple-ipad/` to the version it submits, replacing that version's `en-US` screenshots. Apple ties screenshots to an app version, so a version that is already live keeps the ones it shipped with. `Resubmit iOS for App Store review` uploads them again.
  - When `submit_review` fails with `appStoreVersions … is not in valid state`, the reason is in the API error's `meta.associatedErrors`, which fastlane does not print. Read it with a `POST /v1/reviewSubmissionItems` against the version. A required age-rating question that Apple added, such as `socialMedia`, fails this way; answer it under App Information > Age Rating in App Store Connect, then resubmit.
- **Google Play:** `upload_android_screenshots` runs `fastlane android upload_screenshots` after `submit_android`. It replaces only the `en-US` phone and 10-inch tablet screenshots, never the listing text or changelogs, and skips images whose checksum already matches. The lane stages only `en-US`: supply uploads every locale folder in one edit, and Play rejects F-Droid locales such as `ja`, which fails the whole edit. `Upload Google Play screenshots` reruns the step for the current release without a rebuild.
- **F-Droid:** reads the same files as Google Play. `fastlane/metadata/android/en-US/images/phoneScreenshots/` and `tenInchScreenshots/` hold symlinks to the Google renders. `render.mjs` rewrites them on every render, so added or renamed panels reach Google Play and F-Droid as well.

Fastlane cannot use the Play key Expo stores for `eas submit`. The Play lane reads its own copy of the same service-account key from the `GOOGLE_PLAY_JSON_KEY` file secret in the EAS `production` environment, and that service account needs the Play Console permission **Manage store presence**.

### Watching mobile builds from the terminal

Use the EAS CLI from `packages/app/`:

```bash
cd packages/app

# Recent builds (newest first). Pipe to jq for status only.
npx eas build:list --limit 8 --non-interactive --json | jq '.[] | {platform, status, appVersion, gitCommitHash}'

# Recent EAS workflow runs. This is the source of truth for submit/review jobs.
npx eas workflow:runs --json | jq '.[] | {status, workflowName, trigger, gitCommitHash, startedAt, finishedAt}'

# Filter by platform.
npx eas build:list --platform ios --limit 5 --non-interactive --json
npx eas build:list --platform android --limit 5 --non-interactive --json

# Inspect a specific build.
npx eas build:view <build-id>

# Inspect the full release workflow, including distribute_ios, submit_android,
# and submit_ios_for_review.
npx eas workflow:view <workflow-run-id> --json

# Read submit/review job logs (also check for IOS_REVIEW_SKIPPED on green runs).
npx eas workflow:logs <workflow-job-id> --all-steps --non-interactive

# Stream logs for a build.
npx eas build:view <build-id> --json | jq '.logFiles[]'

# Check live App Store Connect review state + top 5 recent iOS TestFlight builds.
npx eas workflow:run ios-review-status.yml

# Submit a waiting TestFlight build once the review slot is free (default replace_in_review=false skips if still active).
npx eas workflow:run resubmit-ios-review.yml
# Or force-replace an in-flight review for an urgent iOS hotfix:
npx eas workflow:run resubmit-ios-review.yml -F app_version=0.18.1 -F app_build_version=18001999 -F replace_in_review=true

# Cancel an active in-flight iOS App Store review (pass expected_version to guard against version drift).
npx eas workflow:run cancel-ios-review.yml -F expected_version=0.18.0
```

A build's `gitCommitHash` must match the release tag commit. `status` walks through `NEW` → `IN_QUEUE` → `IN_PROGRESS` → `FINISHED` (or `ERRORED`/`CANCELED`). The EAS workflow run's `gitCommitHash` and `trigger` must also match the release tag.

Once a build is `FINISHED`, EAS still has release-critical work to do: Android must submit to the Play Store, and iOS must distribute to the external TestFlight group with Beta App Review submission **and** submit the same build for App Store review. The release is not done until all platforms are on their way through the stores.

For the `Release Mobile` EAS workflow, these jobs must pass:

- `build_ios` — iOS binary built
- `distribute_ios` — iOS binary uploaded once, added to `Paseo Beta`, and submitted for Beta App Review
- `submit_ios_for_review` — iOS build submitted for App Store review via Fastlane
- `build_android` — Android store binary built
- `submit_android` — Android binary submitted to the Play Store
- `upload_android_screenshots` — Google Play screenshots replaced from the repo

Do not treat `build_ios: SUCCESS` or `distribute_ios: SUCCESS` as a completed iOS release. `submit_ios_for_review: FAILURE` means the iOS release is blocked even if the build is visible in TestFlight. Even when `submit_ios_for_review` passes, inspect its log with `npx eas workflow:logs <workflow-job-id> --all-steps --non-interactive` for `IOS_REVIEW_SKIPPED`. If App Store submission was skipped because an earlier version is already in flight, explicitly notify the maintainer with both the in-review version/state and the waiting TestFlight version/build so they can either let the current review finish and run `npx eas workflow:run resubmit-ios-review.yml` later, or replace it with `replace_in_review=true`.

To confirm the submission landed, inspect the EAS workflow with `npx eas workflow:view <workflow-run-id> --json`. App Store Connect (review state for the matching version/build) and the Play Console track are the final ground truth.

## Release completion and heartbeat

A release is in progress once the tag is pushed. Report it as shipped only after every applicable
[sync gate](#sync-gates) and completion checklist item passes.

Immediately after every beta, stable, or promotion tag push, create a heartbeat
that resumes the release in the current conversation. Create it automatically
with `create_heartbeat`. The heartbeat owns the release until it either reaches
the completion checklist or finds a failure that needs new user authority.

Each heartbeat checks the release tag commit, `CI` and `Desktop Packages` for the release branch,
every tag-triggered GitHub Actions run (`Desktop Release`, `Android APK Release`, `Docker`,
`Release Notes Sync`, and `Deploy App` for stable), `Deploy Website` after stable release
publication, npm dist-tags, the GitHub Release body and assets, desktop updater manifests, the
published Docker image, the applicable EAS workflow, the reconcile PR, and remote release branch
cleanup. Inspect the GitHub Release itself and confirm that the macOS, Linux,
Windows, and Android APK assets are present along with the channel manifests
(`latest-mac.yml`, `latest-linux.yml`, and `latest.yml` for stable;
`beta-mac.yml`, `beta-linux.yml`, and `beta.yml` for beta).

For stable releases, also confirm every required mobile build, external
TestFlight distribution, Beta App Review submission, and store submission job
for the release commit. Once the reconcile PR merges and every applicable checklist item passes,
delete the remote release branch (`git push origin --delete release/vX.Y.Z` or
`release/vX.Y.Z-beta.N`), delete the heartbeat, and report the release as shipped.

Pattern:

```jsonc
// mcp__paseo__create_heartbeat arguments
{
  "name": "vX.Y.Z release babysit heartbeat",
  "cron": "*/10 * * * *",
  "timezone": "UTC",
  "maxRuns": 120,
  "expiresIn": "24h",
  "prompt": "Resume the vX.Y.Z release babysit for commit <sha>. Check npm tags; CI and Desktop Packages on release/vX.Y.Z; every tag-triggered GitHub Actions run (Desktop Release, Android APK Release, Docker, Release Notes Sync, and Deploy App on stable) plus Deploy Website after release publish; the published GitHub Release body, expected desktop/APK assets, and channel manifests; the Docker image; the matching EAS workflow (Release Mobile on stable); and the reconcile PR into main. Completion requires every applicable checklist item. For stable, require build_ios, distribute_ios (Paseo Beta external distribution and Beta App Review submission), submit_ios_for_review, build_android, submit_android, and upload_android_screenshots to succeed, and inspect the submit_ios_for_review log for IOS_REVIEW_SKIPPED (if skipped, explicitly report both the in-review version and the waiting TestFlight build to the maintainer). If work is pending, wait for the next heartbeat. If a failure can be retried safely for the same version, follow the failed-release procedure; otherwise report the blocker. When every applicable completion-checklist item passes and the reconcile PR is merged, delete origin/release/vX.Y.Z, delete THIS heartbeat, report shipped, and stop.",
}
```

Run an immediate status check after creating the heartbeat. The heartbeat handles
later transitions and stops itself when the release is complete.

## Release notes on GitHub

The GitHub Release body is populated automatically by the `Release Notes Sync` workflow (`.github/workflows/release-notes-sync.yml`). It triggers on every `v*` tag push and on any push to `main` that touches `CHANGELOG.md`, then runs `scripts/sync-release-notes-from-changelog.mjs` to mirror the matching changelog entry into the release body. You don't need to write release notes on GitHub manually — keep `CHANGELOG.md` correct and the workflow will sync it. To force a re-sync, dispatch the workflow with the tag input.

## Website behavior

- The website download page defaults to GitHub's latest published **stable** release.
- Nightly builds are offered behind the Stable/Nightly switch on `/download` (`?channel=nightly`), never as the default. The switch appears once a published `v*-nightly.*` GitHub prerelease has desktop or Android assets.
- Desktop and Android Nightly links resolve directly from the published `v*-nightly.*` GitHub prereleases (`Alp-x86_64.AppImage` on Linux, versioned installers on macOS/Windows/Android), while `npm` and `ios` status is enriched from `nightly.json` on the newest published Nightly release (`pendingPlatforms.ios` counts as unavailable until approved). "View changes" links directly to `https://github.com/getpaseo/paseo/releases/tag/v<newest>`. Homebrew, Play Store, App Store, Nix, and the Web section stay Stable-only.
- The default download target only moves when you publish the final stable release tag like `v0.1.41`.
- The public `/changelog` page renders `CHANGELOG.md` as-is, so the in-flight `-beta.N` entry shows there once it lands on `main` — that's intended, it's where beta users check what's coming. Only the **default download target** stays pinned to the latest stable; the download links read GitHub's releases API, not the changelog, so a `-beta.N` heading on top never affects them.
- The download page's "What's new" link deep-links the **minor group** anchor (`/changelog#release-0.3`), not the exact entry: the beta entry is renamed on each beta and on promotion, so the minor group remains the durable target. A version with no entry in the bundled changelog — a tag whose changelog commit hasn't redeployed the site yet — links the plain `/changelog` instead of a dead anchor.
- The website itself is deployed by `Deploy Website` (Cloudflare Workers), which redeploys on the `release: published` event emitted when a stable draft is published and on pushes to `main` that touch `CHANGELOG.md` or `packages/website/**`. Its job condition excludes beta prereleases.

## Fixing a failed release build

**NEVER bump the version to fix a build problem.** New versions are reserved for meaningful product changes (features, fixes, improvements). Build/CI failures are fixed on the current version.

If `NPM Release` fails after `npm run release:push` pushed the tag, fix the cause and rerun the failed workflow on the same tag. Do not move or force-push the `v*` tag, because `scripts/publish-release-packages.mjs` skips packages already visible on npm and resumes from the remaining packages. If a newer beta is already published, the script refuses an older beta retry to protect the `beta` dist-tag.

For a manual Desktop or Android rebuild, dispatch the workflow from the release tag. The workflow and checked-out commit must match the tag. A code fix on `main` does not change the tagged source.

For Docker-only retries, **do not push or force-push a `v*` release tag**.
`v*` tag pushes rebuild desktop assets, the Android APK, Docker, release notes,
and EAS mobile release builds. Use the Docker workflow dispatch instead:

```bash
gh workflow run docker.yml \
  --ref main \
  -f paseo_version=X.Y.Z-beta.N \
  -f publish=true
```

This replaces `ghcr.io/<owner>/alp:X.Y.Z-beta.N` in place without touching
desktop, APK, or EAS release builders. The Docker exception is safe because the
dispatch runs from `--ref main` and uses the explicit `paseo_version`; it does
not check out or move the `v*` release tag.

To retry a failed non-Docker release workflow, push a retry tag on the commit
you want to build. Reusing the same tag name is expected: move it with
`git tag -f ...` and push it with `--force` so the workflow rebuilds the commit
you actually want.

A failed desktop build leaves the GitHub Release as a draft. `finalize-rollout`
uploads manifests from successful platforms before it fails. A later
single-platform retry reuses those manifests, stamps the complete set with one
release date, and publishes the draft. A `workflow_dispatch` rebuild with
publishing enabled follows the same path against the existing draft. In
`phucanh08/alp`, a failed local Alp Desktop step is rerun as described under
[Build the installers](#build-the-installers); `desktop-*` tags start no workflow there.

Prefer a tag push over `workflow_dispatch` when rebuilding APK release assets.
Prefer Docker workflow dispatch when rebuilding only the Docker image.

The retry tag patterns below still work and remain the supported way to rebuild specific release targets:

```bash
# Android APK
git tag -f android-v0.1.28 HEAD && git push origin android-v0.1.28 --force
```

This ensures the checkout ref matches the code you want built, with the fix included.

- Never move a `vX.Y.Z` or `vX.Y.Z-beta.N` tag. Use a new version for code changes that affect npm packages.
- `android-vX.Y.Z` rebuilds the Android APK release only

If you decide to publish a release without working desktop builds, inspect its
assets first, then publish it manually:

```bash
RELEASE_LOOKUP=$(node scripts/github-release.mjs --repo "$(gh repo view --json nameWithOwner --jq .nameWithOwner)" --tag vX.Y.Z)
gh release view "$RELEASE_LOOKUP" --json isDraft,isPrerelease,assets
gh release edit "$RELEASE_LOOKUP" --tag vX.Y.Z --draft=false

# Keep a beta marked as a prerelease:
RELEASE_LOOKUP=$(node scripts/github-release.mjs --repo "$(gh repo view --json nameWithOwner --jq .nameWithOwner)" --tag vX.Y.Z-beta.N)
gh release edit "$RELEASE_LOOKUP" --tag vX.Y.Z-beta.N --draft=false --prerelease
```

This bypasses the updater-manifest guarantee. Use it only when the release is
intentionally unavailable to desktop updater clients.

## Notes

- `version:all:*` bumps root, syncs workspace versions and `@alp/*` dependency versions, and
  commits `chore(release): cut <version>` without creating a tag. `release:push` creates and pushes
  the tag atomically after release-branch CI passes.
- `release:push` refuses `main` and any branch outside `release/*`.
- The npm `version` lifecycle regenerates F-Droid changelog files from `CHANGELOG.md` for stable releases only (`npm run fdroid:changelogs`) and stages them, so the release commit and tag carry them. Betas are a no-op. A stable run **aborts the release** if `CHANGELOG.md` has no entry for the version being cut — commit the changelog entry first. See [docs/android.md](android.md) for why these files are generated per ABI.
- `release:prepare` refreshes workspace `node_modules` links to prevent stale types.
- `npm run dev:desktop` and `npm run build:desktop` target the Electron desktop package in `packages/desktop`.
- `NPM Release` runs `scripts/publish-release-packages.mjs` for the pushed tag. It skips versions already visible on npm, retries transient registry errors, and waits for registry propagation. `release:ship` and `release:ship:beta` run `release:push`.
- The website uses GitHub's latest published release API for download links, so published beta prereleases do not replace the stable download target.

See [Release changelog](release-changelog.md) for this section.

## Pre-release dependency checks

Run these checks from the repository root on the release commit before shipping a beta or stable release.
Use Linux x64 so the audit includes the platform-specific dependencies that the CI job checked.

1. Review changes to dependency versions, download URLs, and integrity hashes in `git diff <previous-release-tag> HEAD -- package-lock.json`.
2. Install the exact dependencies from the release lockfile with `npm ci`.
3. Run `npm audit signatures`. Investigate failures before shipping. See [Dependency signature audit](development.md#dependency-signature-audit) for help.

Checking signatures and reviewing the lockfile diff reduce the risk of shipping compromised dependencies.
These checks help prevent supply-chain attacks from reaching users through Alp.

## Pre-release sanity check

Before cutting a **stable** release, the release agent reviews the diff as a last line of defence against shipping bugs. Skip this for betas — the beta itself is the smoke test, and gating each beta on a code review defeats the point of using betas as fast release candidates.

Review the diff between the latest release tag and the resolved release source. Focus on:

1. **Breaking changes** — especially in the WebSocket protocol, agent lifecycle, and any server↔client contract.
2. **Backward compatibility** — the important direction is old app clients talking to newly updated daemons. Users update desktop and daemon first, then keep running the old app for a while. Flag anything that breaks old clients against new daemons or requires both sides to update in lockstep.
3. **Regressions** — anything that looks like it could break existing functionality.

Use `git diff <latest-release-tag>..<release-source-sha>` as the review input. This is a deep sanity check, not a full code review. If anything looks risky, investigate before proceeding and surface the finding to the user.

## Changelog scope

Changelog scope follows the release being described:

Every entry covers `previous stable release → release source`: first beta, later beta, direct stable release, and promotion alike. The beta entry always reads as the stable entry would if the beta were promoted today.

## Completion checklist

### Beta release

- [ ] The release base and changes match the [release base table](#release-base-and-source) and any approved [inventory](#release-inventory)
- [ ] Every PR in the release range has been opened, and its full description and every linked issue have been read before drafting the changelog
- [ ] Fold this beta into the series' single `CHANGELOG.md` entry (heading `## X.Y.Z-beta.N - YYYY-MM-DD`, previous stable → release source), review it against the changelog policy, get approval, and commit it with its [`CHANGELOG.zh-CN.md` translation](release-changelog.md#changelog-translations) before running `release:prep:*`
- [ ] The diff from the previous stable to the resolved release source is classified as patch or minor, with the target version and rationale approved
- [ ] `npm run release:prep:beta:patch`, `release:prep:beta:minor`, or `release:prep:beta:next` created the version commit on `release/vX.Y.Z-beta.N` without a tag, and the pushed branch passed `CI` and `Desktop Packages` before shipping (never relying on `main` CI), with the unmerged reconcile PR opened right after the branch push
- [ ] Complete the [pre-release dependency checks](#pre-release-dependency-checks) on the release commit
- [ ] After go-ahead, `npm run release:push` pushed the `vX.Y.Z-beta.N` tag without triggering a second CI run, while the merge of the green `reconcile/vX.Y.Z-beta.N` PR and the release heartbeat started in parallel (`NPM Release` skips beta tags)
- [ ] The GitHub prerelease was published only after the three beta manifests were uploaded, and it has the changelog body and every expected macOS, Linux, Windows, and Android APK asset
- [ ] GitHub `Desktop Release` workflow for the `v*-beta.N` tag is green
- [ ] The GitHub prerelease contains `beta-mac.yml`, `beta-linux.yml`, and `beta.yml`
- [ ] GitHub `Android APK Release` workflow for the same tag is green
- [ ] GitHub `Docker` workflow is green and the versioned beta image is published without moving `latest`
- [ ] GitHub `Release Notes Sync` mirrored the beta entry into the prerelease body
- [ ] The [reconcile PR](#reconcile-main) brought the shipped changelog entries and version into `main` and merged before cleanup, and `origin/release/vX.Y.Z-beta.N` was deleted after all sync gates passed
- [ ] The release heartbeat was created after the tag push and deleted only after every item above passed

### Stable release (or promotion)

- [ ] Run the pre-release sanity check (see above) and address any findings
- [ ] The diff from the previous stable to the resolved release source is classified as patch or minor, with the target version and rationale approved
- [ ] The release base and changes match the [release base table](#release-base-and-source) and any approved [inventory](#release-inventory)
- [ ] A promotion ships the tested beta's product content after its soak, unless the user explicitly overrode either default
- [ ] Every PR in the release range has been opened, and its full description and every linked issue have been read before drafting the changelog
- [ ] Update `CHANGELOG.md` with user-facing release notes (features, fixes, not refactors). Promotion renames the series' `## X.Y.Z-beta.N` entry to `## X.Y.Z - YYYY-MM-DD` and re-checks it covers the full release. Commit the matching [`CHANGELOG.zh-CN.md` entry](release-changelog.md#changelog-translations) with it
- [ ] Verify the changelog heading follows strict `## X.Y.Z - YYYY-MM-DD` format
- [ ] Ensure local format, lint, and typecheck pass and the working tree is clean before running `release:prep:*`
- [ ] `npm run release:prep:patch`, `release:prep:minor`, or `release:prep:promote` created the version commit on `release/vX.Y.Z` without a tag, and the pushed branch passed `CI` and `Desktop Packages` before shipping (never relying on `main` CI), with the unmerged reconcile PR opened right after the branch push
- [ ] Complete the [pre-release dependency checks](#pre-release-dependency-checks) on the release commit
- [ ] After go-ahead, `npm run release:push` pushed the `vX.Y.Z` tag without triggering a second CI run, while `NPM Release`, the merge of the green `reconcile/vX.Y.Z` PR, and the release heartbeat started in parallel
- [ ] All seven `@alp/*` npm packages show `latest` at the new stable, and `beta` at the new stable too unless an active newer beta holds `beta`
- [ ] The GitHub Release was published only after the three stable manifests were uploaded, and it has the changelog body and every expected macOS, Linux, Windows, and Android APK asset
- [ ] GitHub `Desktop Release` workflow for the `v*` tag is green
- [ ] The GitHub Release contains `latest-mac.yml`, `latest-linux.yml`, and `latest.yml`
- [ ] `latest-mac.yml` contains the current `minimumSystemVersion` guard
- [ ] GitHub `Android APK Release` workflow for the same tag is green
- [ ] GitHub `Docker` workflow is green and both the versioned and `latest` images are published
- [ ] GitHub `Release Notes Sync` is green and the release body matches the stable changelog entry
- [ ] GitHub `Deploy App` workflow for the same tag is green, and `Deploy Website` succeeded after the release published
- [ ] EAS `Release Mobile` workflow for the same tag is green
- [ ] EAS iOS `build_ios` completes for the same tag
- [ ] EAS iOS `distribute_ios` succeeds, uploading the binary once, distributing it to `Paseo Beta`, and submitting it for Beta App Review
- [ ] EAS iOS `submit_ios_for_review` succeeds, putting the build into App Store review (or its log was checked for `IOS_REVIEW_SKIPPED` and the maintainer was notified with both the in-review version and the waiting TestFlight build)
- [ ] EAS Android `build_android` completes for the same tag
- [ ] EAS Android `submit_android` succeeds, putting the build on its Play Store track
- [ ] EAS Android `upload_android_screenshots` succeeds for the same tag
- [ ] The [reconcile PR](#reconcile-main) brought the shipped changelog entries, F-Droid changelogs, and version into `main` and merged before cleanup, and `origin/release/vX.Y.Z` was deleted after all sync gates passed
- [ ] The release heartbeat was created after the tag push and deleted only after every item above passed

## Earlier section links

### Staged rollout (stable channel)

[Continue to Desktop release rollout](release-rollout.md#staged-rollout-stable-channel).

### How a release is published

[Continue to Desktop release rollout](release-rollout.md#how-a-release-is-published).

### Default behavior

[Continue to Desktop release rollout](release-rollout.md#default-behavior).

### Emergency release (rollout_hours=0)

[Continue to Desktop release rollout](release-rollout.md#emergency-release-rollout_hours0).

### Adjusting an already-published release

[Continue to Desktop release rollout](release-rollout.md#adjusting-an-already-published-release).

### Halt a release

[Continue to Desktop release rollout](release-rollout.md#halt-a-release).

### Fix a bad release

[Continue to Desktop release rollout](release-rollout.md#fix-a-bad-release).

### Custom ramp on a manually-dispatched build

[Continue to Desktop release rollout](release-rollout.md#custom-ramp-on-a-manually-dispatched-build).

### Releasing during an active rollout

[Continue to Desktop release rollout](release-rollout.md#releasing-during-an-active-rollout).

### macOS system floor

[Continue to Desktop release rollout](release-rollout.md#macos-system-floor).

### Limitations

[Continue to Desktop release rollout](release-rollout.md#limitations).

### Changelog format

[Continue to Release changelog](release-changelog.md#changelog-format).

### Changelog policy

[Continue to Release changelog](release-changelog.md#changelog-policy).

### Changelog translations

[Continue to Release changelog](release-changelog.md#changelog-translations).

### Changelog ownership

[Continue to Release changelog](release-changelog.md#changelog-ownership).

### Changelog wording

[Continue to Release changelog](release-changelog.md#changelog-wording).

### Changelog conciseness

[Continue to Release changelog](release-changelog.md#changelog-conciseness).

### Changelog highlights

[Continue to Release changelog](release-changelog.md#changelog-highlights).

### Changelog attribution

[Continue to Release changelog](release-changelog.md#changelog-attribution).

### Changelog ordering

[Continue to Release changelog](release-changelog.md#changelog-ordering).
