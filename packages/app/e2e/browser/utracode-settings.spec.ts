import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";

const EVIDENCE_DIR = process.env.UTRACODE_EVIDENCE_DIR;

async function snap(page: import("@playwright/test").Page, name: string) {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`), fullPage: true });
}

test.describe("Host UtraCode settings", () => {
  test("opts a workspace in, toggles a provider and lists the library", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "utracode-ui-" });
    const serverId = getServerId();
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, serverId);
    await openHostSection(page, serverId, "tools");

    const section = page.getByTestId("host-utracode");
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await snap(page, "01-section");

    const optIn = page.getByTestId(`utracode-workspace-${workspace.workspaceId}`);
    await expect(optIn).toBeVisible();
    await optIn.getByRole("switch").click();
    await expect(optIn.getByRole("switch")).toBeChecked();
    await snap(page, "02-opted-in");

    const provider = page.getByTestId("utracode-provider-codex").getByRole("switch");
    await provider.click();
    await expect(provider).not.toBeChecked();
    await provider.click();
    await expect(provider).toBeChecked();

    await expect(page.getByTestId("utracode-entry-guide-implement-feature")).toBeVisible();
    await page.getByTestId("utracode-entry-agent-explorer").getByRole("button").click();
    await expect(page.getByRole("button", { name: "Save host copy" })).toBeVisible();
    // The sheet slides in; capture it once it has settled.
    await page.waitForTimeout(600);
    await snap(page, "03-agent-editor");
    await page.keyboard.press("Escape");

    const runs = page.getByTestId("host-utracode-runs");
    await runs.scrollIntoViewIfNeeded();
    await expect(runs).toBeVisible();
    await expect(runs.getByText("No runs yet.")).toBeVisible();
    await snap(page, "04-runs");
  });
});
