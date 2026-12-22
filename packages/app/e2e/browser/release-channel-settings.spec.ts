import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import {
  chooseReleaseChannel,
  betaQuestions,
  openDesktopUpdateSettings,
  releaseChannelRow,
  storedReleaseChannel,
} from "../support/helpers/release-channel";

// The app reads its version from package.json. A Beta build keeps its two links on Stable, until a
// Stable catches up; a Stable build shows none.
const { version } = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"),
) as { version: string };
const LINKS_ON_STABLE = version.includes("-beta.") ? 2 : 0;

const BETA_WARNING =
  "Beta builds arrive before Stable and may break. Choose Stable if you rely on Alp for everyday work.";

test("choosing Beta warns first, then links to issues and changes", async ({ page }) => {
  await openDesktopUpdateSettings(page);
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(LINKS_ON_STABLE);

  await chooseReleaseChannel(page, "Beta");

  expect(await betaQuestions(page)).toEqual([BETA_WARNING]);
  await expect.poll(() => storedReleaseChannel(page)).toBe("beta");
  await expect(releaseChannelRow(page)).toContainText(
    "Early builds from the Alp releases page. Things may break.",
  );
  await expect(
    releaseChannelRow(page).getByRole("link", { name: "Report an issue" }),
  ).toBeVisible();
  await expect(releaseChannelRow(page).getByRole("link", { name: "View changes" })).toBeVisible();

  await chooseReleaseChannel(page, "Stable");

  expect(await betaQuestions(page)).toHaveLength(1);
  await expect.poll(() => storedReleaseChannel(page)).toBe("stable");
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(LINKS_ON_STABLE);
});

test("declining the Beta warning stays on Stable", async ({ page }) => {
  await openDesktopUpdateSettings(page, { confirmBeta: false });

  await chooseReleaseChannel(page, "Beta");

  expect(await betaQuestions(page)).toEqual([BETA_WARNING]);
  expect(await storedReleaseChannel(page)).toBe("stable");
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(LINKS_ON_STABLE);
});

test("a stored Beta preference shows as Beta", async ({ page }) => {
  await openDesktopUpdateSettings(page, { releaseChannel: "beta" });

  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Beta", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
