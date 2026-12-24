---
name: release-beta
description: Cut a beta release of Alp Desktop. Use when the user says "release beta", "cut a beta", "ship a beta", "beta release", or "/release-beta".
user-invocable: true
---

# Release beta

Alp Desktop is built on this Mac (macOS here, Linux and Windows in Docker) and published by hand.
The tag push starts no workflow. Details and the reasons behind each step:
[Alp Desktop](../../../docs/release.md#alp-desktop). Read it before you start.

Tag: `desktop-vX.Y.Z-beta.N`. Channel: `beta`. The release stays a prerelease.

1. **Prepare.** Follow [Prepare the desktop release](../../../docs/release.md#prepare-the-desktop-release):
   base a first beta on `alp/main` and a follow-up on the previous beta, draft the changelog, and
   **stop for the user's approval of the version and changelog**. Then cut
   `release/desktop-vX.Y.Z-beta.N` in a separate worktree with
   `npm run release:prep:beta:<patch|minor|next>` (run `npm run build:server && npm run build:plugin`
   first if the pre-commit typecheck cannot find `@alp/*`), push the branch to `alp`, and wait for
   `CI` and `Desktop Packages` on that commit. Do the dependency checks.
2. **Dry run** from the release worktree:
   `npm run release:desktop:local -- run --tag desktop-vX.Y.Z-beta.N --dry-run`.
   Fix every `error:` line. Low disk: report the free space it printed and **ask the user what to
   free**; never delete anything yourself.
3. **Build:** `npm run release:desktop:local -- run --tag desktop-vX.Y.Z-beta.N > /tmp/desktop-vX.Y.Z-beta.N.log 2>&1`
   in the background, then read the log. It takes a long time. On failure, fix the cause and run the
   same command again; it resumes at the failed step (`status` shows where it is).
4. **Stop for the user's approval to ship.** Report the `verify` output, the notes from the native
   check, and `release-notes.md`.
5. **Ship:**
   1. `npm run release:push:desktop`
   2. `gh release create desktop-vX.Y.Z-beta.N --repo phucanh08/alp --verify-tag --draft --prerelease --title "Alp desktop-vX.Y.Z-beta.N" --notes-file .dev/desktop-release/desktop-vX.Y.Z-beta.N/release-notes.md $(cat .dev/desktop-release/desktop-vX.Y.Z-beta.N/upload.txt)`
   3. `npm run release:desktop:local -- check-draft --tag desktop-vX.Y.Z-beta.N` must pass.
   4. `gh release edit desktop-vX.Y.Z-beta.N --repo phucanh08/alp --draft=false --prerelease --latest=false`
6. **Verify:** `gh release view desktop-vX.Y.Z-beta.N --repo phucanh08/alp --json isDraft,isPrerelease,assets`
   shows 23 assets, not a draft, a prerelease, and `beta-mac.yml`, `beta-linux.yml`, `beta.yml`.
   Ask the user to run **Check** in an installed beta app. Then
   `npm run release:reconcile -- --ref refs/tags/desktop-vX.Y.Z-beta.N` and open the PR into
   `alp/main`. Remove the release branch after the PR merges.

If the local build cannot run at all, use
[Build on GitHub Actions instead](../../../docs/release.md#build-on-github-actions-instead), with the
user's approval.
