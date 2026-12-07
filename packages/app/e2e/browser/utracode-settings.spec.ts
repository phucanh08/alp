import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { composerLocator } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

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

    // The host default is ON, so a workspace with no flag already shows "Host default (On)".
    const defaultSwitch = page.getByTestId("utracode-default").getByRole("switch");
    await expect(defaultSwitch).toBeChecked();
    const choice = page.getByTestId(`utracode-workspace-${workspace.workspaceId}`);
    await expect(choice).toBeVisible();
    await expect(choice.getByRole("button", { name: /Host default \(On\)/ })).toBeVisible();
    await snap(page, "02-inherits-on");
    await choice.getByRole("button").click();
    await page.getByRole("menuitem", { name: "Off", exact: true }).click();
    await expect(choice.getByRole("button", { name: /: Off$/ })).toBeVisible();
    await choice.getByRole("button").click();
    await page.getByRole("menuitem", { name: /Host default/ }).click();
    await expect(choice.getByRole("button", { name: /Host default \(On\)/ })).toBeVisible();
    await snap(page, "03-back-to-inherit");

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
    await snap(page, "04-agent-editor");
    await page.keyboard.press("Escape");

    const runs = page.getByTestId("host-utracode-runs");
    await runs.scrollIntoViewIfNeeded();
    await expect(runs).toBeVisible();
    await expect(runs.getByText("No runs yet.")).toBeVisible();
    await snap(page, "05-runs");
  });

  test("offers the docs commands in the composer, and not once the workspace is off", async ({
    page,
  }) => {
    const session = await seedMockAgentWorkspace({
      repoPrefix: "utracode-commands-",
      title: "UtraCode commands",
    });
    const serverId = getServerId();
    const docsOptions = page.getByTestId("composer-autocomplete-popover").filter({ visible: true });
    try {
      await openAgentRoute(page, session);
      await composerLocator(page).fill("/docs");
      for (const name of ["/docs-init", "/docs-migrate", "/docs-update"]) {
        await expect(docsOptions.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });
      }
      await snap(page, "06-composer-default-on");

      // Turn the workspace off in settings, then come back: the list is refreshed, not served stale.
      await gotoAppShell(page);
      await openSettings(page);
      await openSettingsHost(page, serverId);
      await openHostSection(page, serverId, "tools");
      const choice = page.getByTestId(`utracode-workspace-${session.workspaceId}`);
      await choice.getByRole("button").click();
      await page.getByRole("menuitem", { name: "Off", exact: true }).click();
      await expect(choice.getByRole("button", { name: /: Off$/ })).toBeVisible();

      await openAgentRoute(page, session);
      await composerLocator(page).fill("/docs");
      await expect(docsOptions.getByText("/docs-init", { exact: true })).toHaveCount(0);
      await snap(page, "07-composer-workspace-off");
    } finally {
      await session.cleanup();
    }
  });
});
