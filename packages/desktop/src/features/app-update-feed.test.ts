// Runs electron-updater's real generic provider against a fake GitHub that lists the tags Alp
// releases next to the tags a real release list also holds (older `v*` tags, Android), the way
// github.com/phucanh08/alp does.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  type ClientRequest,
  createServer,
  type IncomingMessage,
  type RequestOptions,
  request as httpRequest,
} from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import {
  configureRequestOptions,
  configureRequestUrl,
  type DownloadOptions,
  HttpError,
  HttpExecutor,
} from "builder-util-runtime";
import { AppImageUpdater, AppUpdater } from "electron-updater";
import { load } from "js-yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  APP_UPDATE_REPOSITORY,
  buildAppReleaseUrl,
  configureAppUpdateFeed,
  listReleaseTagsFromAtom,
  resolveAppUpdateRelease,
  selectAppUpdateRelease,
} from "./app-update-feed";
import type { AppReleaseChannel } from "./app-update-types";

// Written out in full on purpose: a bulk rename of `paseo` to `alp` must not be able to turn
// these expectations into the thing they are guarding.
const EXPECTED_OWNER = "phucanh08";
const EXPECTED_REPO = "alp";
const RELEASES = `https://github.com/${EXPECTED_OWNER}/${EXPECTED_REPO}/releases`;
const ATOM_FEED_SIZE = 10;

interface FakeRelease {
  tag: string;
  assets: Map<string, string>;
}

function manifest(version: string, fileName: string): string {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${fileName}`,
    "    sha512: c2hh",
    "    size: 1",
    `path: ${fileName}`,
    "sha512: c2hh",
    "releaseDate: '2026-12-14T05:00:00.000Z'",
    "",
  ].join("\n");
}

class FakeGitHub {
  readonly releases: FakeRelease[] = [];
  readonly requested: string[] = [];
  /** Which release GitHub marks "Latest". Defaults to the newest Stable published. */
  latestTag: string | null | undefined;
  /** false answers api.github.com the way an exhausted anonymous rate limit does. */
  apiAvailable = true;

  /** A desktop release with the manifests electron-builder writes for its channel. */
  publishDesktop(version: string, { manifests = true }: { manifests?: boolean } = {}): void {
    const channel = version.includes("-beta.") ? "beta" : "latest";
    const assets = new Map<string, string>();
    if (manifests) {
      assets.set(`${channel}-mac.yml`, manifest(version, `Alp-${version}-arm64.zip`));
      assets.set(`${channel}-linux.yml`, manifest(version, "Alp-x86_64.AppImage"));
      assets.set(`${channel}.yml`, manifest(version, `Alp-Setup-${version}-x64.exe`));
    }
    this.releases.push({ tag: `desktop-v${version}`, assets });
  }

  /** A release this updater must never read: older `v*` tags, Android, anything else. */
  publishOther(tag: string): void {
    this.releases.push({ tag, assets: new Map() });
  }

  respond(rawUrl: string): string {
    this.requested.push(rawUrl);
    const url = new URL(rawUrl);
    if (url.hostname === "api.github.com") {
      if (
        !this.apiAvailable ||
        url.pathname !== `/repos/${EXPECTED_OWNER}/${EXPECTED_REPO}/releases`
      ) {
        throw new HttpError(403, "rate limit exceeded");
      }
      return JSON.stringify(
        this.releases
          .slice(-100)
          .toReversed()
          .map((release) => ({ tag_name: release.tag })),
      );
    }
    if (url.hostname !== "github.com") {
      throw new HttpError(404, `Unexpected host ${url.hostname}`);
    }
    const base = `/${EXPECTED_OWNER}/${EXPECTED_REPO}/releases`;
    if (url.pathname === `${base}.atom`) return this.atomFeed();
    if (url.pathname === `${base}/latest`) {
      const newestStable = this.releases.findLast((r) => /^desktop-v\d+\.\d+\.\d+$/.test(r.tag));
      const tag = this.latestTag === undefined ? (newestStable?.tag ?? null) : this.latestTag;
      return JSON.stringify({ tag_name: tag });
    }
    const download = new RegExp(`^${base}/download/([^/]+)/([^/]+)$`).exec(url.pathname);
    const asset = download
      ? this.releases.find((release) => release.tag === download[1])?.assets.get(download[2])
      : undefined;
    if (asset === undefined) {
      throw new HttpError(404, `Not Found: ${url.pathname}`);
    }
    return asset;
  }

  private atomFeed(): string {
    const entries = this.releases
      .slice(-ATOM_FEED_SIZE)
      .toReversed()
      .map(
        (release) =>
          `<entry><title>${release.tag}</title>` +
          `<link rel="alternate" type="text/html" href="${RELEASES}/tag/${release.tag}"/>` +
          "<content>No content.</content></entry>",
      );
    return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;
  }
}

class LoopbackHttpExecutor extends HttpExecutor<ClientRequest> {
  createRequest(
    options: RequestOptions,
    callback: (response: IncomingMessage) => void,
  ): ClientRequest {
    return httpRequest(options, callback);
  }

  async download(url: URL, destination: string, options: DownloadOptions): Promise<string> {
    return options.cancellationToken.createPromise((resolve, reject, onCancel) => {
      const requestOptions: RequestOptions = {
        headers: options.headers || undefined,
      };
      configureRequestUrl(url, requestOptions);
      configureRequestOptions(requestOptions);
      this.doDownload(
        requestOptions,
        {
          destination,
          options,
          onCancel,
          callback: (error: Error | null) => {
            if (error == null) {
              resolve(destination);
            } else {
              reject(error);
            }
          },
          responseHandler: null,
        },
        0,
      );
    });
  }
}

class HarnessUpdater extends AppUpdater {
  readonly feedUrls: string[] = [];

  constructor(
    version: string,
    userDataPath: string,
    github: FakeGitHub,
    platform: NodeJS.Platform = "darwin",
  ) {
    super(null, {
      version,
      name: "Alp",
      isPackaged: true,
      appUpdateConfigPath: path.join(userDataPath, "app-update.yml"),
      userDataPath,
      baseCachePath: userDataPath,
      whenReady: () => Promise.resolve(),
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    });
    this.logger = null;
    this.autoDownload = false;
    // electron-updater reads these two internals when it creates a provider.
    Reflect.set(this, "_testOnlyOptions", { platform });
    Reflect.set(this, "httpExecutor", {
      request: async (options: { protocol: string; hostname: string; path: string }) =>
        github.respond(`${options.protocol}//${options.hostname}${options.path}`),
    });
  }

  setFeedURL(options: Parameters<AppUpdater["setFeedURL"]>[0]): void {
    this.feedUrls.push(
      typeof options === "string" ? options : String((options as { url?: string }).url),
    );
    super.setFeedURL(options);
  }

  protected async doDownloadUpdate(downloadUpdateOptions: {
    updateInfoAndProvider: {
      info: unknown;
      provider: { resolveFiles(info: unknown): { url: URL }[] };
    };
  }): Promise<string[]> {
    const { info, provider } = downloadUpdateOptions.updateInfoAndProvider;
    return provider.resolveFiles(info).map((file) => file.url.href);
  }

  quitAndInstall(): void {}
}

let userDataPath = "";
let previousUpdaterArch: string | undefined;

beforeAll(async () => {
  userDataPath = await mkdtemp(path.join(os.tmpdir(), "alp-update-feed-"));
  // Alp ships Linux x64 only. electron-updater asks an arm64 host for `*-linux-arm64.yml`.
  previousUpdaterArch = process.env.TEST_UPDATER_ARCH;
  process.env.TEST_UPDATER_ARCH = "x64";
});

afterAll(async () => {
  if (previousUpdaterArch === undefined) {
    delete process.env.TEST_UPDATER_ARCH;
  } else {
    process.env.TEST_UPDATER_ARCH = previousUpdaterArch;
  }
  await rm(userDataPath, { recursive: true, force: true });
});

/** What the desktop app does on a check: pick the release, point the updater at it, check. */
async function check(
  github: FakeGitHub,
  channel: AppReleaseChannel,
  installedVersion: string,
  platform: NodeJS.Platform = "darwin",
): Promise<string> {
  const updater = new HarnessUpdater(installedVersion, userDataPath, github, platform);
  try {
    const release = await resolveAppUpdateRelease(channel, async (url) => github.respond(url));
    configureAppUpdateFeed(updater, release);
    const result = await updater.checkForUpdates();
    if (!result) {
      return "inactive";
    }
    return result.isUpdateAvailable ? `update ${result.updateInfo.version}` : "up to date";
  } catch (error) {
    return `error ${(error as { code?: string }).code ?? (error as Error).message}`;
  }
}

function githubWithHistory(): FakeGitHub {
  const github = new FakeGitHub();
  github.publishOther("v0.0.1-beta.14");
  github.publishOther("v0.21.0");
  github.publishDesktop("0.20.0-beta.1");
  github.publishDesktop("0.20.3");
  github.publishOther("android-v0.20.3");
  return github;
}

describe("the update repository", () => {
  it("is phucanh08/alp, never a Paseo repository", async () => {
    expect(APP_UPDATE_REPOSITORY).toEqual({ owner: EXPECTED_OWNER, repo: EXPECTED_REPO });

    const github = githubWithHistory();
    const updater = new HarnessUpdater("0.20.0", userDataPath, github);
    const release = await resolveAppUpdateRelease("stable", async (url) => github.respond(url));
    configureAppUpdateFeed(updater, release);

    expect(updater.feedUrls).toEqual([`${RELEASES}/download/desktop-v0.20.3`]);
    expect(
      github.requested.every(
        (url) =>
          url.startsWith(RELEASES) ||
          url.startsWith(`https://api.github.com/repos/${EXPECTED_OWNER}/${EXPECTED_REPO}/`),
      ),
    ).toBe(true);
    expect(buildAppReleaseUrl("0.20.3")).toBe(`${RELEASES}/tag/desktop-v0.20.3`);
  });

  it("is the repository electron-builder writes into app-update.yml", async () => {
    const config = load(
      await readFile(path.join(__dirname, "../../electron-builder.yml"), "utf8"),
    ) as { publish: { provider: string; owner: string; repo: string } };

    expect(config.publish).toMatchObject({
      provider: "github",
      owner: EXPECTED_OWNER,
      repo: EXPECTED_REPO,
    });
  });

  it("does not appear under another owner in the update sources", async () => {
    for (const file of ["app-update-feed.ts", "auto-updater.ts"]) {
      const source = await readFile(path.join(__dirname, file), "utf8");
      expect(source).not.toMatch(/getpaseo|getalp/i);
    }
  });
});

describe("selecting the release for a channel", () => {
  const tags = [
    "v0.0.1-beta.14",
    "v0.21.0",
    "android-v0.30.0",
    "desktop-v0.20.0-beta.4",
    "desktop-v0.20.3",
    "desktop-v0.23.0-beta.1",
    "desktop-v0.20.3-rc.1",
    "desktop-v1.0",
    "desktop-v0.30.0-beta.0",
    "other-desktop-v9.9.9",
  ];

  it("gives Stable only Stable desktop releases", () => {
    expect(selectAppUpdateRelease(tags, "stable")).toEqual({
      tag: "desktop-v0.20.3",
      version: "0.20.3",
      manifestChannel: "latest",
    });
  });

  it("gives Beta the newest of Beta and Stable, by version", () => {
    expect(selectAppUpdateRelease(tags, "beta")).toEqual({
      tag: "desktop-v0.23.0-beta.1",
      version: "0.23.0-beta.1",
      manifestChannel: "beta",
    });
    expect(selectAppUpdateRelease([...tags, "desktop-v0.23.0"], "beta")).toEqual({
      tag: "desktop-v0.23.0",
      version: "0.23.0",
      manifestChannel: "latest",
    });
    expect(
      selectAppUpdateRelease(["desktop-v0.24.0-beta.2", "desktop-v0.24.0-beta.10"], "beta"),
    ).toMatchObject({ version: "0.24.0-beta.10" });
  });

  it("orders by version, not by position in the feed", () => {
    // A hotfix of an older line is listed first and must not hide the newer Beta.
    expect(
      selectAppUpdateRelease(["desktop-v0.20.4", "desktop-v0.23.0-beta.1"], "beta"),
    ).toMatchObject({
      version: "0.23.0-beta.1",
    });
  });

  it("finds nothing when no desktop release matches", () => {
    expect(selectAppUpdateRelease(["v0.21.0", "android-v1.0.0"], "beta")).toBeNull();
    expect(selectAppUpdateRelease(["desktop-v0.23.0-beta.1"], "stable")).toBeNull();
  });

  it("reads tags out of releases.atom", () => {
    const github = githubWithHistory();
    expect(listReleaseTagsFromAtom(github.respond(`${RELEASES}.atom`))).toEqual([
      "android-v0.20.3",
      "desktop-v0.20.3",
      "desktop-v0.20.0-beta.1",
      "v0.21.0",
      "v0.0.1-beta.14",
    ]);
  });

  it("refuses to build a release URL for anything but a desktop version", () => {
    for (const version of ["", "0.20", "latest", "0.20.3-nightly.1", "0.20.3/../../x", "v0.20.3"]) {
      expect(buildAppReleaseUrl(version)).toBeNull();
    }
    expect(buildAppReleaseUrl("0.23.0-beta.1")).toBe(`${RELEASES}/tag/desktop-v0.23.0-beta.1`);
  });
});

describe("checking against the release list", () => {
  it("keeps Stable on Stable and moves Beta to the newest build", async () => {
    const github = githubWithHistory();

    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");
    expect(await check(github, "beta", "0.20.0")).toBe("update 0.20.3");

    github.publishDesktop("0.21.1-beta.1");
    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");
    expect(await check(github, "beta", "0.20.0")).toBe("update 0.21.1-beta.1");
    expect(await check(github, "beta", "0.21.1-beta.1")).toBe("up to date");

    github.publishDesktop("0.21.1-beta.2");
    expect(await check(github, "beta", "0.21.1-beta.1")).toBe("update 0.21.1-beta.2");

    // A Stable newer than the last Beta reaches Beta installs through the latest*.yml manifest.
    github.publishDesktop("0.22.0");
    expect(await check(github, "beta", "0.21.1-beta.2")).toBe("update 0.22.0");
    expect(await check(github, "stable", "0.20.3")).toBe("update 0.22.0");
  });

  it("never downgrades", async () => {
    const github = githubWithHistory();
    github.publishDesktop("0.21.1-beta.1");

    // Switching from Beta back to Stable keeps the installed Beta until a newer Stable ships.
    expect(await check(github, "stable", "0.21.1-beta.1")).toBe("up to date");
    expect(await check(github, "beta", "0.22.0")).toBe("up to date");
  });

  it("reports a release without manifests as an unpublished channel, not an HTTP error", async () => {
    const github = githubWithHistory();
    github.publishDesktop("0.23.0-beta.1", { manifests: false });
    github.publishDesktop("0.23.0", { manifests: false });

    expect(await check(github, "beta", "0.20.0")).toBe("error ERR_UPDATER_CHANNEL_FILE_NOT_FOUND");
    expect(await check(github, "stable", "0.20.0")).toBe(
      "error ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    );
  });

  it("reports a channel with no desktop release as unpublished", async () => {
    const github = new FakeGitHub();
    github.publishOther("v0.0.1-beta.14");
    github.publishDesktop("0.20.0-beta.1");

    expect(await check(github, "stable", "0.19.0")).toBe("error ERR_UPDATER_NO_PUBLISHED_VERSIONS");
    expect(await check(github, "beta", "0.19.0")).toBe("update 0.20.0-beta.1");
  });

  it("finds a Stable that fell out of the 10 newest releases through the Latest release", async () => {
    const github = new FakeGitHub();
    github.apiAvailable = false;
    github.publishDesktop("0.20.3");
    for (let beta = 1; beta <= ATOM_FEED_SIZE + 2; beta += 1) {
      github.publishDesktop(`0.21.0-beta.${beta}`);
    }

    expect(listReleaseTagsFromAtom(github.respond(`${RELEASES}.atom`))).not.toContain(
      "desktop-v0.20.3",
    );
    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");
  });

  it("is not misled by a Latest pointer at a release that is not a desktop Stable", async () => {
    const github = githubWithHistory();
    github.apiAvailable = false;
    github.latestTag = "android-v0.20.3";
    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");

    github.latestTag = "desktop-v0.21.1-beta.1";
    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");
  });

  it("finds a Beta that Android releases pushed out of the Atom feed while Latest points elsewhere", async () => {
    const github = githubWithHistory();
    github.publishDesktop("0.21.1-beta.1");
    for (let build = 1; build <= ATOM_FEED_SIZE + 2; build += 1) {
      github.publishOther(`android-v0.21.1-${build}`);
    }
    github.latestTag = "android-v0.21.1-12";

    expect(listReleaseTagsFromAtom(github.respond(`${RELEASES}.atom`))).not.toContain(
      "desktop-v0.21.1-beta.1",
    );
    expect(await check(github, "beta", "0.20.0")).toBe("update 0.21.1-beta.1");
    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");

    // Without the API the feed alone cannot see the Beta, and says so by showing the older Stable.
    github.apiAvailable = false;
    expect(await check(github, "beta", "0.20.0")).toBe("error ERR_UPDATER_NO_PUBLISHED_VERSIONS");
  });

  it("finds a Stable that 100 newer releases pushed out of the API list through Latest", async () => {
    const github = new FakeGitHub();
    github.publishDesktop("0.20.3");
    for (let build = 1; build <= 100; build += 1) {
      github.publishOther(`android-v0.21.0-${build}`);
    }
    github.latestTag = "desktop-v0.20.3";

    expect(await check(github, "stable", "0.20.0")).toBe("update 0.20.3");
  });

  it("resolves the installer of each platform from the selected release", async () => {
    const github = githubWithHistory();
    github.publishDesktop("0.21.1-beta.1");
    const tag = "desktop-v0.21.1-beta.1";
    const expectedByPlatform: [NodeJS.Platform, string][] = [
      ["darwin", `${RELEASES}/download/${tag}/Alp-0.21.1-beta.1-arm64.zip`],
      ["linux", `${RELEASES}/download/${tag}/Alp-x86_64.AppImage`],
      ["win32", `${RELEASES}/download/${tag}/Alp-Setup-0.21.1-beta.1-x64.exe`],
    ];

    for (const [platform, expectedUrl] of expectedByPlatform) {
      const updater = new HarnessUpdater("0.20.0", userDataPath, github, platform);
      const release = await resolveAppUpdateRelease("beta", async (url) => github.respond(url));
      configureAppUpdateFeed(updater, release);
      const result = await updater.checkForUpdates();
      expect(result?.updateInfo.version).toBe("0.21.1-beta.1");
      expect(await updater.downloadUpdate(result?.cancellationToken)).toEqual([expectedUrl]);
    }
  });

  it("downloads and SHA-512 verifies an installer over HTTP", async () => {
    const version = "0.21.1-beta.1";
    const payload = Buffer.from("alp-beta-appimage-binary-payload-v1");
    const fixture = await startLoopbackFixture({ version, payload });

    try {
      const { updater } = await fixture.createUpdater();
      const release = await resolveAppUpdateRelease("beta", async (url) => fixture.fetchText(url));
      fixture.configure(updater, release);
      const checkResult = await updater.checkForUpdates();
      expect(checkResult?.updateInfo.version).toBe(version);

      const downloadedFiles = await updater.downloadUpdate(checkResult?.cancellationToken);
      expect(downloadedFiles).toHaveLength(1);
      expect(await readFile(downloadedFiles[0])).toEqual(payload);
      expect(fixture.requestedPaths).toContain(
        `/${EXPECTED_OWNER}/${EXPECTED_REPO}/releases/download/desktop-v${version}/beta-linux.yml`,
      );

      fixture.setServedPayload(Buffer.from("tampered-beta-appimage-binary-payload!!"));
      const { updater: tamperUpdater } = await fixture.createUpdater();
      fixture.configure(tamperUpdater, release);
      const tamperCheck = await tamperUpdater.checkForUpdates();
      await expect(tamperUpdater.downloadUpdate(tamperCheck?.cancellationToken)).rejects.toThrow(
        /sha512 checksum mismatch/i,
      );
    } finally {
      await fixture.cleanup();
    }
  });
});

async function startLoopbackFixture({ version, payload }: { version: string; payload: Buffer }) {
  const tag = `desktop-v${version}`;
  const base = `/${EXPECTED_OWNER}/${EXPECTED_REPO}/releases`;
  const sha512 = createHash("sha512").update(payload).digest("base64");
  const betaLinuxYml = [
    `version: ${version}`,
    "files:",
    "  - url: Alp-x86_64.AppImage",
    `    sha512: ${sha512}`,
    `    size: ${payload.byteLength}`,
    "path: Alp-x86_64.AppImage",
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-18T05:00:00.000Z'",
    "",
  ].join("\n");
  const atomXml =
    '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">' +
    `<entry><link rel="alternate" type="text/html" href="${RELEASES}/tag/${tag}"/></entry>` +
    "</feed>";

  const requestedPaths: string[] = [];
  let servedPayload = payload;
  const server = createServer((req, res) => {
    const requestPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    requestedPaths.push(requestPath);
    if (requestPath === `${base}/download/${tag}/beta-linux.yml`) {
      res.writeHead(200, { "content-type": "text/yaml" });
      res.end(betaLinuxYml);
      return;
    }
    if (requestPath === `${base}/download/${tag}/Alp-x86_64.AppImage`) {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(servedPayload.byteLength),
      });
      res.end(servedPayload);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });

  const rootDir = await mkdtemp(path.join(os.tmpdir(), "alp-beta-download-"));
  const installedAppImage = path.join(rootDir, "installed-Alp-x86_64.AppImage");
  await writeFile(installedAppImage, "previous-stable-appimage");

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const previousAppImageEnv = process.env.APPIMAGE;
  process.env.APPIMAGE = installedAppImage;

  let updaterCount = 0;
  const createUpdater = async () => {
    updaterCount += 1;
    const cacheDir = await mkdtemp(path.join(rootDir, `cache-${updaterCount}-`));
    const configPath = path.join(cacheDir, "app-update.yml");
    await writeFile(
      configPath,
      `provider: github\nowner: ${EXPECTED_OWNER}\nrepo: ${EXPECTED_REPO}\nupdaterCacheDirName: alp-updater\n`,
    );
    const updater = new AppImageUpdater(null, {
      version: "0.20.0",
      name: "Alp",
      isPackaged: true,
      appUpdateConfigPath: configPath,
      userDataPath: cacheDir,
      baseCachePath: cacheDir,
      whenReady: () => Promise.resolve(),
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    });
    updater.logger = null;
    updater.autoDownload = false;
    updater.disableDifferentialDownload = true;
    Reflect.set(updater, "_testOnlyOptions", { platform: "linux" });
    Reflect.set(updater, "httpExecutor", new LoopbackHttpExecutor());
    return { updater };
  };

  return {
    requestedPaths,
    fetchText: async (url: string) => {
      if (url === `${RELEASES}.atom`) return atomXml;
      throw new HttpError(404, url);
    },
    /** configureAppUpdateFeed with the GitHub host swapped for the loopback server. */
    configure(updater: AppImageUpdater, release: Parameters<typeof configureAppUpdateFeed>[1]) {
      configureAppUpdateFeed(
        {
          setFeedURL(options) {
            const url = new URL(options.url);
            url.protocol = "http:";
            url.host = `127.0.0.1:${port}`;
            updater.setFeedURL({ provider: "generic", url: url.toString() });
          },
          set allowPrerelease(value: boolean) {
            updater.allowPrerelease = value;
          },
          get allowPrerelease() {
            return updater.allowPrerelease;
          },
          set channel(value: string | null) {
            updater.channel = value;
          },
          get channel() {
            return updater.channel;
          },
          set allowDowngrade(value: boolean) {
            updater.allowDowngrade = value;
          },
          get allowDowngrade() {
            return updater.allowDowngrade;
          },
        },
        release,
      );
    },
    setServedPayload(nextPayload: Buffer) {
      servedPayload = nextPayload;
    },
    createUpdater,
    async cleanup() {
      if (previousAppImageEnv === undefined) {
        delete process.env.APPIMAGE;
      } else {
        process.env.APPIMAGE = previousAppImageEnv;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(rootDir, { recursive: true, force: true });
    },
  };
}
