import { expect, test } from "../support/fixtures";
import {
  chooseReleaseChannel,
  betaQuestions,
  openDesktopUpdateSettings,
  releaseChannelRow,
  storedReleaseChannel,
} from "../support/helpers/release-channel";

const BETA_WARNING =
  "Beta builds arrive before Stable and may break. Choose Stable if you rely on Alp for everyday work.";

test("choosing Beta warns first, then links to issues and changes", async ({ page }) => {
  await openDesktopUpdateSettings(page);
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(0);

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
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(0);
});

test("declining the Beta warning stays on Stable", async ({ page }) => {
  await openDesktopUpdateSettings(page, { confirmBeta: false });

  await chooseReleaseChannel(page, "Beta");

  expect(await betaQuestions(page)).toEqual([BETA_WARNING]);
  expect(await storedReleaseChannel(page)).toBe("stable");
  await expect(releaseChannelRow(page).getByRole("link")).toHaveCount(0);
});

test("a stored Beta preference shows as Beta", async ({ page }) => {
  await openDesktopUpdateSettings(page, { releaseChannel: "beta" });

  await expect(
    releaseChannelRow(page).getByRole("button", { name: "Beta", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
