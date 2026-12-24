---
name: release-stable
description: Cut a stable release of Alp Desktop (fresh patch or minor, or promote from beta). Use when the user says "release stable", "ship stable", "promote", "release:patch", "release:minor", "release:promote", or "/release-stable".
user-invocable: true
---

# Release stable

Alp Desktop is built on this Mac (macOS here, Linux and Windows in Docker) and published by hand.
The tag push starts no workflow. Details and the reasons behind each step:
[Alp Desktop](../../../docs/release.md#alp-desktop). Read it before you start.

Tag: `desktop-vX.Y.Z`. Channel: `latest`. The release is marked latest.

1. **Prepare.** Follow [Prepare the desktop release](../../../docs/release.md#prepare-the-desktop-release):
   choose a direct release from `alp/main` or a promotion of the tested beta, draft the changelog,
   and **stop for the user's approval of the version and changelog**. Then cut
   `release/desktop-vX.Y.Z` in a separate worktree with `npm run release:prep:<patch|minor|promote>`
   (run `npm run build:server && npm run build:plugin` first if the pre-commit typecheck cannot find
   `@alp/*`), push the branch to `alp`, and wait for `CI` and `Desktop Packages` on that commit. Do
   the dependency and sanity checks.
2. **Dry run** from the release worktree:
   `npm run release:desktop:local -- run --tag desktop-vX.Y.Z --dry-run`.
   Fix every `error:` line. Low disk: report the free space it printed and **ask the user what to
   free**; never delete anything yourself.
3. **Build:** `npm run release:desktop:local -- run --tag desktop-vX.Y.Z > /tmp/desktop-vX.Y.Z.log 2>&1`
   in the background, then read the log. It takes a long time. On failure, fix the cause and run the
   same command again; it resumes at the failed step (`status` shows where it is).
4. **Stop for the user's approval to ship.** Report the `verify` output, the notes from the native
   check, and `release-notes.md`.
5. **Ship:**
   1. `npm run release:push:desktop`
   2. `gh release create desktop-vX.Y.Z --repo phucanh08/alp --verify-tag --draft --title "Alp desktop-vX.Y.Z" --notes-file .dev/desktop-release/desktop-vX.Y.Z/release-notes.md $(cat .dev/desktop-release/desktop-vX.Y.Z/upload.txt)`
   3. `npm run release:desktop:local -- check-draft --tag desktop-vX.Y.Z` must pass.
   4. `gh release edit desktop-vX.Y.Z --repo phucanh08/alp --draft=false --latest`
6. **Verify:** `gh release view desktop-vX.Y.Z --repo phucanh08/alp --json isDraft,isPrerelease,assets`
   shows 23 assets, not a draft, not a prerelease, and `latest-mac.yml`, `latest-linux.yml`,
   `latest.yml`. Ask the user to run **Check** in an installed stable app. Then
   `npm run release:reconcile -- --ref refs/tags/desktop-vX.Y.Z` and open the PR into `alp/main`.
   Remove the release branch after the PR merges.

If the local build cannot run at all, use
[Build on GitHub Actions instead](../../../docs/release.md#build-on-github-actions-instead), with the
user's approval.
