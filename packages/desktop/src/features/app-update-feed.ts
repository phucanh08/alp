import { newError } from "builder-util-runtime";
import { isNewerVersion } from "./app-update-version.js";
import type { AppReleaseChannel } from "./app-update-types.js";

/** The only repository Alp Desktop updates from. Never a Paseo repository. */
export const APP_UPDATE_REPOSITORY = { owner: "phucanh08", repo: "alp" } as const;

const RELEASES_URL = `https://github.com/${APP_UPDATE_REPOSITORY.owner}/${APP_UPDATE_REPOSITORY.repo}/releases`;
const RELEASES_API_URL = `https://api.github.com/repos/${APP_UPDATE_REPOSITORY.owner}/${APP_UPDATE_REPOSITORY.repo}/releases?per_page=100`;

// Desktop releases are tagged `desktop-vX.Y.Z` (Stable) and `desktop-vX.Y.Z-beta.N` (Beta). The
// repository also lists other tags (older `v*` tags, Android), which are never updates.
const DESKTOP_TAG = /^desktop-v(\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?)$/;
const DESKTOP_VERSION = /^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/;

export interface AppUpdateRelease {
  tag: string;
  version: string;
  /** Manifest family published with this release: `latest*.yml` or `beta*.yml`. */
  manifestChannel: "latest" | "beta";
}

export type AppUpdateFetchText = (url: string, accept: string) => Promise<string>;

export function parseDesktopReleaseTag(tag: string): AppUpdateRelease | null {
  const version = DESKTOP_TAG.exec(tag)?.[1];
  if (!version) return null;
  return { tag, version, manifestChannel: version.includes("-beta.") ? "beta" : "latest" };
}

/**
 * Picks the newest release the channel accepts. Stable accepts only Stable releases. Beta accepts
 * both, so a Stable newer than the last Beta reaches Beta installs. Order is by version, not by
 * publish date, so a Stable hotfix of an older line never hides a newer Beta.
 */
export function selectAppUpdateRelease(
  tags: readonly string[],
  channel: AppReleaseChannel,
): AppUpdateRelease | null {
  let selected: AppUpdateRelease | null = null;
  for (const tag of tags) {
    const release = parseDesktopReleaseTag(tag);
    if (!release) continue;
    if (channel === "stable" && release.manifestChannel !== "latest") continue;
    if (!selected || isNewerVersion(release.version, selected.version)) {
      selected = release;
    }
  }
  return selected;
}

export function listReleaseTagsFromAtom(atomXml: string): string[] {
  return [...atomXml.matchAll(/href="[^"]*\/releases\/tag\/([^"/]+)"/g)].map((match) => match[1]);
}

/** The GitHub Release page of one desktop version. Null for anything that is not a desktop version. */
export function buildAppReleaseUrl(version: string): string | null {
  return DESKTOP_VERSION.test(version) ? `${RELEASES_URL}/tag/desktop-v${version}` : null;
}

async function listTagsFromApi(fetchText: AppUpdateFetchText): Promise<string[]> {
  const releases = JSON.parse(await fetchText(RELEASES_API_URL, "application/vnd.github+json"));
  if (!Array.isArray(releases)) throw new Error("Unexpected releases response.");
  return releases.flatMap((release) =>
    typeof release?.tag_name === "string" ? [release.tag_name] : [],
  );
}

async function fetchLatestTag(fetchText: AppUpdateFetchText): Promise<string | null> {
  try {
    const body = JSON.parse(await fetchText(`${RELEASES_URL}/latest`, "application/json"));
    return typeof body?.tag_name === "string" ? body.tag_name : null;
  } catch {
    // The "Latest" pointer only covers a Stable that has fallen out of the 10 newest entries of
    // releases.atom; the feed alone still answers.
    return null;
  }
}

/**
 * The 100 newest releases from the GitHub API cover a release the Atom feed (10 entries) has
 * pushed out. The API allows 60 anonymous requests an hour per address, so a refusal falls back
 * to the Atom feed plus the "Latest" pointer, which is not rate limited.
 */
async function listReleaseTags(fetchText: AppUpdateFetchText): Promise<string[]> {
  let tags: string[];
  try {
    tags = await listTagsFromApi(fetchText);
  } catch {
    const atom = await fetchText(`${RELEASES_URL}.atom`, "application/atom+xml, application/xml");
    tags = listReleaseTagsFromAtom(atom);
  }
  // 100 newer Android or Beta releases can still push the newest Stable out of either list.
  const latestTag = await fetchLatestTag(fetchText);
  return latestTag ? [...tags, latestTag] : tags;
}

/** Reads the release list and returns the release the channel installs, or throws "no published". */
export async function resolveAppUpdateRelease(
  channel: AppReleaseChannel,
  fetchText: AppUpdateFetchText,
): Promise<AppUpdateRelease> {
  const release = selectAppUpdateRelease(await listReleaseTags(fetchText), channel);
  if (!release) {
    throw newError(
      `No ${channel} desktop release is published at ${RELEASES_URL}`,
      "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
    );
  }
  return release;
}

/**
 * Points an electron-updater instance at one release's download folder. The folder holds that
 * release's manifests and installers, so electron-updater never chooses a release itself.
 *
 * Applies properties in the required order: setting `channel` enables downgrades inside
 * electron-updater, so `allowDowngrade = false` must follow. An install never moves to an older
 * build, so switching from Beta to Stable keeps the installed Beta until a newer Stable ships.
 */
export function configureAppUpdateFeed(
  updater: {
    setFeedURL(options: { provider: "generic"; url: string }): void;
    allowPrerelease: boolean;
    channel: string | null;
    allowDowngrade: boolean;
  },
  release: AppUpdateRelease,
): void {
  updater.setFeedURL({ provider: "generic", url: `${RELEASES_URL}/download/${release.tag}` });
  updater.allowPrerelease = release.manifestChannel === "beta";
  updater.channel = release.manifestChannel;
  updater.allowDowngrade = false;
}
