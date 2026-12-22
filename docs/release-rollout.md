# Desktop release rollout

Follow the [release playbook](release.md) for the release steps around a desktop rollout.

Alp releases (`phucanh08/alp`) have no stages. `finalize-rollout` does not run there, so the
manifests carry no `rolloutHours` and every install takes a release at its next check. The staged
rollout below describes the Paseo workflow this fork inherits. Alp's channels are Stable and Beta;
macOS installs only get a notice and open the release page ([fork identity](fork-identity.md#updates)).

## Staged rollout (stable channel)

A stable desktop release reaches automatic updates in stages, so a bad release reaches few installs before you stop it. Each install decides locally from two fields in the release manifests, `releaseDate` and `rolloutHours`. No server tracks installs.

| Stage          | Rule                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| Canary         | For the first 8 hours, 5% of installs are admitted.                                                      |
| Ramp           | From 8 hours to `rolloutHours` (18 by default), admission rises in a straight line from 5% to 100%.      |
| Check interval | An install asks GitHub for the latest release at most once every 6 hours.                                |
| Cooldown       | After an install updates, it skips paced releases for 24 hours.                                          |
| Staged update  | An install that holds a downloaded update keeps it and does not download the paced release that follows. |

A paced release is a stable release with `rolloutHours` above 0. When `rolloutHours` is under 16, the canary hold is half of `rolloutHours`.

Every release places each install at a new position in the rollout, so the canary group changes with each release. With one or two releases per day, an install updates at most once every 24 hours and skips the releases in between.

These paths skip the stages:

- A manual check (**Check**) always asks GitHub and always offers the latest release.
- A release with `rolloutHours: 0` is an emergency release. Every install takes it at its next check, during a cooldown too, and it replaces a staged update.
- The beta channel has no stages. A beta install takes each release at its next check.

The **Notify** update mode follows the same stages and prompts instead of downloading. **Off** makes no automatic requests.

`packages/desktop/src/features/app-update-rollout.ts` owns the curve. `app-update-pacing.ts` owns the check interval and the cooldown, and `app-update-service.ts` owns the staged update.

### How a release is published

The `finalize-rollout` job in `desktop-release.yml` stamps `releaseDate` and `rolloutHours` into the GitHub Release manifests (`latest-mac.yml`, `latest-linux.yml`, `latest.yml`). Desktop release builds publish in two phases:

- The GitHub Release stays a draft while platform build jobs upload the installers/packages (`.dmg`, `.zip`, `.exe`, `.AppImage`, etc.).
- The final job merges and stamps every channel manifest, uploads them with the final `releaseDate` and `rolloutHours`, then publishes the GitHub Release.

Drafts do not appear in GitHub's releases feed. Updater clients continue to see the previous complete release until all three manifests are available. If a desktop build or manifest upload fails, the new release stays a draft.

### Default behavior

Follow the [standard stable release procedure](release.md#standard-release-stable). The tag push starts
the desktop release workflow, which sets an 18-hour rollout when it publishes the release.

The `rollout_hours` input on `desktop-release.yml` is read only on `workflow_dispatch`. Tag-push runs always use 18. To get any other rollout duration on a fresh release, use the post-publish flip below.

### Emergency release (rollout_hours=0)

Follow the [standard stable release procedure](release.md#standard-release-stable). Wait for Desktop
Release to publish, then update the manifests to admit everyone at once.

```bash
# 1. Wait for Desktop Release to publish the GitHub Release.
gh run watch <desktop-release-run-id> --exit-status

# 2. Flip the published manifests to an emergency release.
gh workflow run desktop-rollout.yml \
  -f tag=v0.1.64 \
  -f rollout_hours=0
```

Dispatch only after `finalize-rollout` has published the release. Until then the release is a draft, and a draft has no tag: `desktop-rollout.yml` looks the release up by tag and fails with `release not found`. The concurrency group `desktop-rollout-<tag>` that the two workflows share orders them only once both are queued; it does not hold an early dispatch until the draft is published.

The first public manifests carry `rolloutHours=18` for the minutes between publish and the flip. An install sees the flip at its next check, which is up to 6 hours after its previous one. In automatic mode it then downloads the release and installs it when the app quits.

### Adjusting an already-published release

To change the rollout duration on a release that already shipped, use the `desktop-rollout.yml` workflow. It edits the manifests in place on the GitHub release without rebuilding anything. It rewrites only `rolloutHours`. `releaseDate` is preserved, so the rollout clock keeps running from the original publish time.

To slow a rollout down, for example to 72 hours since the original release:

```bash
gh workflow run desktop-rollout.yml \
  -f tag=v0.1.42 \
  -f rollout_hours=72
```

`rollout_hours` is the total duration since the original release date. If `v0.1.42` was published 2 hours ago and you set `rollout_hours=72`, the ramp finishes 70 hours from now.

A longer rollout does not stop a release. The canary group still updates. To stop a release, [halt it](#halt-a-release).

The dispatch is idempotent and shares the `desktop-rollout-<tag>` concurrency group with `desktop-release.yml`'s `finalize-rollout` job, so it serializes safely against an in-flight tag-push pipeline targeting the same release.

### Halt a release

Stable installs and the download page follow the release that GitHub marks as latest. To stop a release, mark the last good release as latest:

```bash
# v0.1.41 is the last good release.
gh release edit v0.1.41 --latest

# Prints v0.1.41 when the halt is in effect.
gh release view --json tagName --jq .tagName
```

The halt applies to every stable install from its next check, including installs older than the staged rollout:

- An install that has not downloaded the halted release no longer sees it.
- An install that downloaded it asks GitHub again before it installs at quit, and drops the download.
- An install that already runs the halted release stays on it, because the app never downgrades. [Ship a fix](#fix-a-bad-release).

A halt does not reach the beta channel. Beta installs read the release list by date and still take the halted release.

To resume a halted release, run `gh release edit v0.1.42 --latest` with its tag.

### Fix a bad release

1. [Halt](#halt-a-release) the bad release.
2. Ship the fix as the next patch with the [standard stable release procedure](release.md#standard-release-stable).
3. After Desktop Release publishes the fix, make sure that GitHub marks it as latest:

   ```bash
   gh release view --json tagName --jq .tagName
   ```

   If the command prints another tag, run `gh release edit <fix-tag> --latest`.

4. Flip the fix to an [emergency release](#emergency-release-rollout_hours0):

   ```bash
   gh workflow run desktop-rollout.yml \
     -f tag=<fix-tag> \
     -f rollout_hours=0
   ```

Do not leave the fix as a paced release. The installs that took the bad release are in their 24-hour cooldown and skip a paced release. An install that holds the bad release as a staged update, and did not check during the halt, keeps it when a paced release follows. An emergency release reaches both.

### Custom ramp on a manually-dispatched build

`desktop-release.yml` accepts `rollout_hours` only on `workflow_dispatch`, which is the path used to rebuild an existing tag. On that path, you can stamp a different ramp directly:

```bash
gh workflow run desktop-release.yml \
  --ref v0.1.43 \
  -f tag=v0.1.43 \
  -f rollout_hours=6
```

For a fresh release with a custom ramp, follow the [emergency release procedure](#emergency-release-rollout_hours0)
and set `rollout_hours` to your chosen duration.

### Releasing during an active rollout

If you ship N+1 while N is still ramping, N+1 starts a new rollout from its own publish time, and the rollout of N ends because installs no longer see its manifests.

An install that holds N as a staged update keeps N when N+1 is a paced release, and installs N when the app quits. It then waits out its cooldown before it takes a later paced release. The hold covers only paced patch releases that the install saw one after the other. If the install missed a release, it evaluates the newest release instead: it replaces N when it is admitted, and drops N when it is not.

A minor or major release always ends the hold. The version numbers do not show whether a fix shipped between `0.17.4` and `0.18.0`, so the install treats `0.18.0` as if it missed a release.

Before an install at quit, the app asks GitHub for the latest release for up to five seconds. If that check does not finish in time, the app exits without installing the staged update.

### macOS system floor

The desktop app requires macOS 13 or newer. Keep both release guards when the floor changes:

- `packages/desktop/electron-builder.yml` writes the macOS version to `LSMinimumSystemVersion` for new installs.
- `scripts/merge-mac-manifest.mjs` writes the matching Darwin kernel version to `minimumSystemVersion` in the update manifest. Existing clients check this before downloading an update.

macOS 13 maps to Darwin 22. The two values use different version domains; do not copy the macOS version into the update manifest.

### Limitations

- A release cannot be recalled from an install that runs it. `allowDowngrade` is `false`. [Halt](#halt-a-release) the release to protect the other installs, then [ship a fix](#fix-a-bad-release).
- An emergency release reaches a running install at its next check, up to 6 hours after its previous one. A manual check sees it at once.
- Installs older than the canary and cooldown build have neither. They ramp in a straight line over `rolloutHours` and check every 30 minutes. Installs older than the staged rollout ignore `rolloutHours` and update at once.
- The app window starts every automatic check. A release whose window does not load cannot update itself, and its users must download a new build from the website. Smoke the packaged app before you publish.
