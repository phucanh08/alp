import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openSettingsSection } from "../support/helpers/settings";
import { seedWorkspace, type SeedDaemonClient } from "../support/helpers/seed-client";

// Every daemon path of these specs lives under a throwaway HOME, so the developer's own
// `~/alp-bot` and `~/alp-bots` are never read or created.
const HOME = path.join(tmpdir(), `alp-several-bots-home-${process.pid}`);
test.use({ e2eDaemonEnvironment: { HOME, USERPROFILE: HOME } });

// The daemon of these specs writes about 90 MB under HOME. It is this spec's own directory, so it
// goes when the file's tests end, passed or not.
test.afterAll(async () => {
  await rm(HOME, { recursive: true, force: true });
});

const SHOTS = process.env.E2E_BOT_SHOTS ?? "";

interface BotProfile {
  id: string;
  name: string | null;
  icon: string | null;
  directory: string;
  projects: string[];
}

/** The Bot calls of the daemon client that the seed client's type does not list. */
interface BotClient {
  createBot(options: {
    name: string;
    icon?: string | null;
    specialty?: string;
    provider?: string | null;
    model?: string | null;
  }): Promise<BotProfile>;
  deleteBot(id: string): Promise<void>;
  listBots(): Promise<BotProfile[]>;
  createBotAutonomyGrant(options: {
    botId?: string;
    serverId: string;
    directory: string;
  }): Promise<{ id: string }>;
  listBotAutonomyGrants(options?: { botId?: string }): Promise<{ id: string; botId: string }[]>;
}

const botApi = (client: SeedDaemonClient) => client as unknown as BotClient;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  // Sidebars and sheets slide; a picture taken mid-slide shows neither state.
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function agentsOfBots(client: SeedDaemonClient) {
  const { entries } = await client.fetchAgents({ scope: "active" });
  return entries
    .map((entry) => entry.agent)
    .filter((agent) => agent.metadata?.["alp.bot"] !== undefined);
}

async function removeBotProjects(client: SeedDaemonClient): Promise<void> {
  const { entries } = await client.fetchWorkspaces();
  // The daemon reports real paths; a temp HOME is often a symlink (macOS keeps /var in /private).
  const home = await realpath(HOME);
  const ids = new Set(
    entries
      .filter((workspace) => (workspace.projectRootPath ?? "").startsWith(home))
      .map((workspace) => workspace.projectId),
  );
  for (const projectId of ids) await client.removeProject(projectId).catch(() => undefined);
}

async function waitForBotRow(page: Page, id: string) {
  const row = page.getByTestId(`sidebar-bot-${id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

async function openSidebarSettings(page: Page): Promise<void> {
  await openSettings(page);
  await openSettingsSection(page, "sidebar");
  await expect(page.getByTestId("settings-bot-profile")).toBeVisible({ timeout: 30_000 });
}

async function sendFirstMessage(page: Page, text: string): Promise<void> {
  await page.getByTestId("bot-input").fill(text);
  await page.getByTestId("bot-send").click();
  await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
}

test.describe("Several Bots", () => {
  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
  });

  test("a host with only the first Bot keeps its row, its route and its Settings", async ({
    page,
  }) => {
    await gotoAppShell(page);
    const row = page.getByTestId("sidebar-bot");
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid^="sidebar-bot-"]')).toHaveCount(0);

    await row.click();
    await expect(page).toHaveURL(/\/bot$/);
    await expect(page.getByTestId("bot-screen")).toBeVisible();
    await expect(page.getByTestId("bot-autonomy")).toBeVisible();
    await expect(row).toHaveAttribute("aria-selected", "true");

    await openSidebarSettings(page);
    await expect(page.getByTestId("bot-settings-row-default")).toBeVisible();
    await page.getByTestId("bot-settings-edit-default").click();
    await page.getByLabel("Name", { exact: true }).fill("Cafe");
    await page.getByLabel("Icon (emoji)").fill("☕");
    await page.getByTestId("bot-form-save").click();
    await expect(page.getByTestId("bot-form")).toHaveCount(0);
    await expect(page.getByTestId("bot-settings-row-default")).toContainText("Cafe");
    await shot(page, "settings-wide-one-bot");

    await page.goto("/");
    await expect(page.getByTestId("sidebar-bot")).toHaveAttribute("aria-label", "Cafe", {
      timeout: 30_000,
    });
  });

  test("a Bot added in Settings gets its own row and its own chat", async ({ page }) => {
    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-bot")).toBeVisible({ timeout: 30_000 });
    await openSidebarSettings(page);

    await page.getByTestId("bot-settings-add").click();
    await page.getByLabel("Name", { exact: true }).fill("DevOps");
    await page.getByLabel("Icon (emoji)").fill("🚀");
    await page.getByLabel("Specialty").fill("deploy, CI and servers");
    await shot(page, "settings-wide-add");
    await page.getByTestId("bot-form-save").click();
    await expect(page.getByTestId("bot-form")).toHaveCount(0);
    await expect(page.getByTestId("bot-settings-row-devops")).toContainText("DevOps");

    await page.goto("/");
    const row = await waitForBotRow(page, "devops");
    await expect(row).toHaveAttribute("aria-label", "DevOps");
    await row.click();
    await expect(page).toHaveURL(/\/bot\?id=devops$/);
    await expect(page.getByText("I'm DevOps, in charge of deploy, CI and servers.")).toBeVisible();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("sidebar-bot")).toHaveAttribute("aria-selected", "false");
    await expect(page.locator('[data-testid^="sidebar-bot"][aria-selected="true"]')).toHaveCount(1);
  });

  test("two Bots keep their agents, /clear, memory, grants and workers apart", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const alpha = await client.createBot({
      name: "Alpha",
      icon: "🅰️",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    const beta = await client.createBot({
      name: "Beta",
      icon: "🅱️",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    const repo = await seedWorkspace({ repoPrefix: "several-bots-grant-" });
    try {
      await client.createBotAutonomyGrant({
        botId: alpha.id,
        serverId: process.env.E2E_SERVER_ID ?? "",
        directory: repo.repoPath,
      });

      await gotoAppShell(page);
      await (await waitForBotRow(page, alpha.id)).click();
      await sendFirstMessage(page, "hello alpha");
      await expect(page.getByTestId("bot-autonomy-grant")).toBeVisible();
      await expect(page.locator('[data-testid^="bot-autonomy-row-"]')).toHaveCount(1);

      await (await waitForBotRow(page, beta.id)).click();
      await expect(page).toHaveURL(/\/bot\?id=beta$/);
      // Beta has no chat of its own yet, and none of Alpha's grants.
      await expect(page.getByTestId("bot-input")).toBeVisible();
      await expect(page.getByTestId("bot-chat")).toHaveCount(0);
      await expect(page.locator('[data-testid^="bot-autonomy-row-"]')).toHaveCount(0);
      await sendFirstMessage(page, "hello beta");

      const agents = await agentsOfBots(e2eWorkerClient);
      const byBot = new Map(agents.map((agent) => [agent.metadata?.["alp.bot-id"], agent]));
      expect(byBot.get("alpha")?.cwd).toBe(alpha.directory);
      expect(byBot.get("beta")?.cwd).toBe(beta.directory);
      expect(byBot.get("alpha")?.id).not.toBe(byBot.get("beta")?.id);
      expect(await client.listBotAutonomyGrants({ botId: "beta" })).toEqual([]);
      await shot(page, "bot-second-wide");

      // Each Bot's memory is its own file in its own directory.
      const memory = async (bot: BotProfile) =>
        readFile(path.join(bot.directory, ".alp", "memory", "MEMORY.md"), "utf8");
      expect(await memory(alpha)).toContain("Alpha");
      expect(await memory(alpha)).not.toContain("Beta");
      expect(await memory(beta)).toContain("Beta");
      expect(await memory(beta)).not.toContain("Alpha");

      // `/clear` in Beta archives Beta's agent only.
      await page.getByRole("textbox").last().fill("/clear");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
      const remaining = await agentsOfBots(e2eWorkerClient);
      expect(remaining.map((agent) => agent.metadata?.["alp.bot-id"])).toEqual(["alpha"]);
      await expect(page.locator('[data-testid^="sidebar-bot"][aria-selected="true"]')).toHaveCount(
        1,
      );

      await (await waitForBotRow(page, alpha.id)).click();
      await expect(page.getByTestId("bot-chat")).toBeVisible();
    } finally {
      await repo.cleanup();
    }
  });

  test("a rename in Settings or by the Bot itself reaches the sidebar", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const gamma = await client.createBot({
      name: "Gamma",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    await gotoAppShell(page);
    const row = await waitForBotRow(page, gamma.id);
    await expect(row).toHaveAttribute("aria-label", "Gamma");

    await openSidebarSettings(page);
    await page.getByTestId("bot-settings-edit-gamma").click();
    await page.getByLabel("Name", { exact: true }).fill("Gamma2");
    await page.getByLabel("Icon (emoji)").fill("🌿");
    await page.getByTestId("bot-form-save").click();
    await expect(page.getByTestId("bot-settings-row-gamma")).toContainText("Gamma2");
    await page.goto("/");
    await expect(await waitForBotRow(page, gamma.id)).toHaveAttribute("aria-label", "Gamma2");

    // The Bot edits its own memory during a turn; the list is read again when the turn ends.
    await (await waitForBotRow(page, gamma.id)).click();
    await sendFirstMessage(page, "hello gamma");
    const memoryPath = path.join(gamma.directory, ".alp", "memory", "MEMORY.md");
    const text = await readFile(memoryPath, "utf8");
    await writeFile(memoryPath, text.replace(/Name: .*/u, "Name: Gamma3"));
    await page.getByRole("textbox").last().fill("one more");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`sidebar-bot-${gamma.id}`)).toHaveAttribute(
      "aria-label",
      "Gamma3",
      { timeout: 30_000 },
    );
  });

  test("a removed or unknown Bot leads back to the first Bot, never a blank screen", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const temp = await client.createBot({
      name: "Temp",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    page.on("dialog", (dialog) => void dialog.accept());
    await gotoAppShell(page);
    await (await waitForBotRow(page, temp.id)).click();
    await expect(page).toHaveURL(/\/bot\?id=temp$/);

    await openSidebarSettings(page);
    await page.getByTestId("bot-settings-edit-temp").click();
    await page.getByTestId("bot-form-remove").click();
    await expect(page.getByTestId("bot-settings-row-temp")).toHaveCount(0, { timeout: 30_000 });
    expect(await client.listBots()).toHaveLength(1);

    await page.goBack();
    await expect(page).toHaveURL(/\/bot$/, { timeout: 30_000 });
    await expect(page.getByTestId("bot-screen")).toBeVisible();
    await expect(page.locator('[data-testid^="sidebar-bot-"]')).toHaveCount(0);

    await page.goto("/bot?id=nope");
    await expect(page).toHaveURL(/\/bot$/, { timeout: 30_000 });
    await expect(page.getByTestId("bot-screen")).toBeVisible();
  });

  test("every Bot's directory stays out of the project list", async ({ page, e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    const delta = await client.createBot({
      name: "Delta",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    await gotoAppShell(page);
    await (await waitForBotRow(page, delta.id)).click();
    await sendFirstMessage(page, "hello delta");
    expect((await agentsOfBots(e2eWorkerClient)).length).toBe(1);
    await page.getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    // The directory is a project the daemon knows, with and without a live agent.
    const { entries } = await e2eWorkerClient.fetchWorkspaces();
    expect(entries.some((entry) => entry.projectRootPath === delta.directory)).toBe(true);
    await expect(page.getByText("delta", { exact: true })).toHaveCount(0);
  });

  test("on a compact screen the Bots and their Settings fit", async ({ page, e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    const epsilon = await client.createBot({ name: "Epsilon", icon: "🧪", specialty: "tests" });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await page.getByTestId("menu-button").first().click();
    const row = await waitForBotRow(page, epsilon.id);
    await shot(page, "sidebar-compact");
    await row.click();
    await expect(page).toHaveURL(/\/bot\?id=epsilon$/);
    await expect(page.getByText("I'm Epsilon, in charge of tests.")).toBeVisible();
    await shot(page, "bot-compact");

    await page.goto("/settings/sidebar");
    await expect(page.getByTestId("settings-bot-profile")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("bot-settings-edit-epsilon").click();
    await expect(page.getByTestId("bot-form")).toBeVisible();
    await shot(page, "settings-compact");
  });
});
