import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { expectFileTabOpen } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { installLocalDesktopHost } from "../support/helpers/local-desktop-host";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsSection } from "../support/helpers/settings";
import { seedWorkspace, type SeedDaemonClient } from "../support/helpers/seed-client";

/** The agent-embed module: `function AgentEmbed(` in a dev bundle, `.AgentEmbed=function` minified. */
const DEFINES_AGENT_EMBED = /\bfunction AgentEmbed\(|\.AgentEmbed\s*=\s*function\b/;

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
  updateBot(options: {
    id: string;
    name?: string;
    provider?: string | null;
    model?: string | null;
    thinkingOptionId?: string | null;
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
  await page.getByTestId("bot-intro-composer").getByRole("textbox").fill(text);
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
      await expect(page.getByTestId("bot-intro-composer").getByRole("textbox")).toBeVisible();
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

  test("a Bot has a session's tab strip: its chat first, files and terminals beside it, kept through /clear, its own per Bot", async ({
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
    // The mock provider's read tool call names `src/large-file.txt`.
    await mkdir(path.join(alpha.directory, "src"), { recursive: true });
    await writeFile(path.join(alpha.directory, "src", "large-file.txt"), "Kept beside the Bot.\n");
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    await (await waitForBotRow(page, alpha.id)).click();

    // Before the first message the strip holds the Bot's tab alone; `+` waits for a workspace.
    const visible = (testId: string) => page.getByTestId(testId).filter({ visible: true });
    const botTab = visible(`workspace-tab-bot_${alpha.id}`);
    await expect(botTab).toBeVisible({ timeout: 30_000 });
    await expect(botTab).toContainText("Alpha");
    await expect(visible("workspace-new-tab-button")).toHaveCount(0);
    await shot(page, "desktop-bot-tab-only");

    await sendFirstMessage(page, "hello alpha");
    // The first agent registered the Bot's directory, so the workspace and its `+` are there.
    const plus = visible("workspace-new-tab-button");
    await expect(plus).toBeVisible({ timeout: 30_000 });
    await expect(botTab).toContainText("Alpha");
    await expect(visible(`workspace-tab-bot_${alpha.id}`)).toHaveCount(1);

    // `+` offers what a session offers, except another chat in the Bot's hidden directory.
    await plus.click();
    const menu = visible("workspace-new-tab-menu");
    await expect(menu.getByTestId("workspace-new-tab-menu-terminal")).toBeVisible();
    await expect(menu.getByTestId("workspace-new-tab-menu-agent")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // A file the Bot's chat points at opens as a tab beside it, on the Bot's screen.
    await expect(visible("bot-chat").getByText("(end of synthetic stream)")).toBeVisible({
      timeout: 30_000,
    });
    await visible("bot-chat")
      .getByRole("textbox")
      .last()
      .fill("emit 64 byte file agent stream payload");
    await page.keyboard.press("Enter");
    const readCall = visible("tool-call-badge").last();
    await expect(readCall).toBeVisible({ timeout: 30_000 });
    await readCall.hover();
    await visible("tool-call-open-file").click();
    await expectFileTabOpen(page, "src/large-file.txt");
    await expect(page).toHaveURL(new RegExp(`/bot\\?id=${alpha.id}$`));
    await expect(visible("bot-tasks-column")).toBeVisible();
    await shot(page, "desktop-file-tab-and-tasks");

    // Back to the chat, then a terminal through `+`.
    await botTab.click();
    await expect(visible("bot-chat")).toBeVisible();
    await plus.click();
    await visible("workspace-new-tab-menu-terminal").first().click();
    const terminalTabs = page
      .locator('[data-testid^="workspace-tab-terminal_"]')
      .filter({ visible: true });
    await expect(terminalTabs).toHaveCount(1, { timeout: 30_000 });
    await expect(page).toHaveURL(new RegExp(`/bot\\?id=${alpha.id}$`));

    // `/clear` keeps the tabs beside the chat, and the next agent lands in the same workspace.
    await botTab.click();
    await visible("bot-chat").getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    await expect(botTab).toBeVisible();
    await expectFileTabOpen(page, "src/large-file.txt");
    await expect(terminalTabs).toHaveCount(1);
    await shot(page, "desktop-after-clear");
    await sendFirstMessage(page, "hello again");
    await expectFileTabOpen(page, "src/large-file.txt");
    await expect(terminalTabs).toHaveCount(1);
    const { entries } = await e2eWorkerClient.fetchWorkspaces();
    expect(entries.filter((entry) => entry.workspaceDirectory === alpha.directory)).toHaveLength(1);

    // Another Bot has tabs of its own.
    await (await waitForBotRow(page, beta.id)).click();
    await expect(visible(`workspace-tab-bot_${beta.id}`)).toBeVisible({ timeout: 30_000 });
    await expect(visible(`workspace-tab-bot_${alpha.id}`)).toHaveCount(0);
    await expect(visible("workspace-tab-file_src/large-file.txt")).toHaveCount(0);
    await expect(terminalTabs).toHaveCount(0);
    await (await waitForBotRow(page, alpha.id)).click();
    await expectFileTabOpen(page, "src/large-file.txt");
    await expect(terminalTabs).toHaveCount(1);

    // A phone uses the session's tab switcher, without a new chat.
    await page.setViewportSize({ width: 390, height: 844 });
    const trigger = visible("workspace-tab-switcher-trigger");
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    await expect(trigger).toContainText("3");
    await shot(page, "compact");
    await trigger.click();
    await expect(visible("workspace-tab-switcher-new-terminal")).toBeVisible();
    await expect(page.getByTestId("workspace-tab-switcher-new-agent")).toHaveCount(0);
    // The switcher names the Bot's tab as the strip does, not with the generic label.
    await expect(page.getByText("Alpha", { exact: true }).filter({ visible: true })).toHaveCount(2);
    await expect(page.getByText("Bot", { exact: true }).filter({ visible: true })).toHaveCount(0);
    await shot(page, "compact-switcher");
  });

  test("an ordinary session keeps its strip and its New agent next to a Bot's", async ({
    page,
  }) => {
    const repo = await seedWorkspace({ repoPrefix: "bot-tabs-ordinary-" });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoAppShell(page);
      await gotoWorkspace(page, repo.workspaceId);
      const plus = page.getByTestId("workspace-new-tab-button").filter({ visible: true });
      await expect(plus).toBeVisible();
      await expect(page.locator('[data-testid^="workspace-tab-bot_"]')).toHaveCount(0);
      await shot(page, "desktop-ordinary-session");
      await plus.click();
      await expect(
        page.getByTestId("workspace-new-tab-menu-agent").filter({ visible: true }),
      ).toBeVisible();
    } finally {
      await repo.cleanup();
    }
  });

  test("in a Mac window the Bot's header has no Explorer toggle, and its Tasks toggle takes the click", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const delta = await client.createBot({
      name: "Delta",
      icon: "🔺",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    const repo = await seedWorkspace({ repoPrefix: "bot-tabs-mac-titlebar-" });
    try {
      // The Mac app draws an ordinary workspace's Explorer toggle in the window's title bar.
      await installLocalDesktopHost(page, repo.repoPath, { windowChromeMode: "native-mac" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await gotoAppShell(page);
      const visible = (testId: string) => page.getByTestId(testId).filter({ visible: true });

      await (await waitForBotRow(page, delta.id)).click();
      await sendFirstMessage(page, "hello delta");
      // With the Bot's workspace there, the screen is the workspace's own, title bar and all.
      await expect(visible("workspace-new-tab-button")).toBeVisible({ timeout: 30_000 });
      await expect(visible("bot-tasks-column")).toBeVisible();
      // The Bot screen has no Explorer, so nothing of it may sit over the Bot's own buttons.
      await expect(visible("workspace-explorer-toggle")).toHaveCount(0);
      await shot(page, "mac-titlebar-bot");
      await visible("bot-tasks-toggle").click();
      await expect(page.getByTestId("bot-tasks-column")).toHaveCount(0);
      await visible("bot-tasks-toggle").click();
      await expect(visible("bot-tasks-column")).toBeVisible();

      // An ordinary workspace keeps its Explorer toggle in the title bar, and it still works.
      // A desktop host restores its last screen on load, so go there as a person does.
      await page.getByTestId(`sidebar-workspace-row-${getServerId()}:${repo.workspaceId}`).click();
      await expect(visible("workspace-tabs-row").first()).toBeVisible({ timeout: 30_000 });
      const explorerToggle = visible("workspace-explorer-toggle");
      await expect(explorerToggle).toHaveCount(1, { timeout: 30_000 });
      const expanded = await explorerToggle.getAttribute("aria-expanded");
      await explorerToggle.click();
      await expect(explorerToggle).not.toHaveAttribute("aria-expanded", expanded ?? "");
      await shot(page, "mac-titlebar-ordinary");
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

  test("a Bot added, renamed or removed by another client shows at once, and typed text survives the removal", async ({
    page,
    e2eWorkerClient,
  }) => {
    // The worker's own daemon client stands for the CLI or another device: not this app.
    const client = botApi(e2eWorkerClient);
    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-bot")).toBeVisible({ timeout: 30_000 });

    const zeta = await client.createBot({
      name: "Zeta",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    const row = await waitForBotRow(page, zeta.id);
    await client.updateBot({ id: zeta.id, name: "Zed" });
    await expect(row).toHaveAttribute("aria-label", "Zed", { timeout: 10_000 });

    await row.click();
    await expect(page).toHaveURL(new RegExp(`/bot\\?id=${zeta.id}$`));
    const box = page.getByTestId("bot-intro-composer").getByRole("textbox");
    await box.fill("half a thought for Zed");
    await client.deleteBot(zeta.id);

    await expect(page.getByTestId(`sidebar-bot-${zeta.id}`)).toHaveCount(0, { timeout: 10_000 });
    await expect(page).toHaveURL(/\/bot$/, { timeout: 10_000 });
    await expect(page.getByTestId("bot-removed-toast")).toContainText("Zed was removed");
    await expect(
      page.getByTestId("bot-intro-composer").filter({ visible: true }).getByRole("textbox"),
    ).toHaveValue("half a thought for Zed");
    await shot(page, "bot-removed-elsewhere");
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

  test("a Bot's chat opens with a session's loading state, never a file's", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const loader = await client.createBot({
      name: "Loader",
      provider: "mock",
      model: "e2e-fast-stream",
    });
    // Hold the chat's code, which loads on first use, so the wait stays on screen. A dev bundle
    // names its file after the module (agent-embed/index.bundle); the static export CI runs names
    // it index-<hash>.js. Pick it by the export it defines, which both forms keep.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    await gotoAppShell(page);
    await (await waitForBotRow(page, loader.id)).click();
    await page.route(
      (url) => /\.(?:js|bundle)$/.test(url.pathname),
      async (route) => {
        const response = await route.fetch();
        if (DEFINES_AGENT_EMBED.test(await response.text())) {
          held += 1;
          await released;
        }
        await route.fulfill({ response });
      },
    );
    await page.getByTestId("bot-intro-composer").getByRole("textbox").fill("hello loader");
    await page.getByTestId("bot-send").click();
    const chat = page.getByTestId("bot-chat").filter({ visible: true });
    try {
      // The chat's code is known only once its file has arrived, so wait for the hold, then
      // check the wait shown while it lasts.
      await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
      await expect(chat.getByTestId("bot-chat-loading")).toBeVisible();
      await expect(page.getByTestId("file-preview-loading")).toHaveCount(0);
      await shot(page, "bot-chat-loading");
    } finally {
      release();
    }
    await expect(chat.getByText("(end of synthetic stream)")).toBeVisible({ timeout: 30_000 });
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

/** The Bot's saved choice, read from the host. */
async function savedChoice(client: BotClient, id: string) {
  const bot = (await client.listBots()).find((candidate) => candidate.id === id) as
    | (BotProfile & {
        provider?: string | null;
        model?: string | null;
        thinkingOptionId?: string | null;
      })
    | undefined;
  return {
    provider: bot?.provider ?? null,
    model: bot?.model ?? null,
    thinkingOptionId: bot?.thinkingOptionId ?? null,
  };
}

/** What the app stored as remembered choices, the chat's and the Bots'; runs in the page. */
function readPreferenceValues(): Array<string | null> {
  const keys = Object.keys(window.localStorage).filter(
    (key) =>
      key.startsWith("@alp:bot-form-preferences:") || key === "@alp:create-agent-preferences",
  );
  return keys.map((key) => window.localStorage.getItem(key));
}

/** What the app stored under the Bot composer's own keys; runs in the page. */
function readBotPreferenceValues(): Array<string | null> {
  const keys = Object.keys(window.localStorage).filter((key) =>
    key.startsWith("@alp:bot-form-preferences:"),
  );
  return keys.map((key) => window.localStorage.getItem(key));
}

async function chooseThinking(page: Page, label: string): Promise<void> {
  await page.getByTestId("agent-thinking-selector").filter({ visible: true }).first().click();
  // The menu is a popover over the box; its rows are the only visible text with that label.
  await page.getByText(label, { exact: true }).filter({ visible: true }).last().click();
}

test.describe("The first message has the chat's controls", () => {
  test.use({ locale: "vi-VN" });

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

  test("what is picked before the first message is the Bot's, in the chat and after /clear", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Picker", icon: "🎛️", provider: "mock" });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();

    const intro = page.getByTestId("bot-intro-composer");
    const modelPill = intro.getByTestId("combined-model-selector").filter({ visible: true });
    await expect(modelPill).toBeVisible({ timeout: 30_000 });
    await expect(intro.getByTestId("mode-control").filter({ visible: true })).toBeVisible();
    await shot(page, "picker-intro-wide-vi");

    // On a phone the same controls are there.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(modelPill).toBeVisible();
    await shot(page, "picker-intro-phone-vi");
    await page.setViewportSize({ width: 1280, height: 720 });

    // A model picked in the box is saved in the Bot's profile as soon as it is picked.
    await modelPill.click();
    await page.getByTestId("model-row-mock-ten-second-stream").click();
    await expect
      .poll(() => savedChoice(client, bot.id))
      .toEqual({ provider: "mock", model: "ten-second-stream", thinkingOptionId: "low" });
    await expect(modelPill).toContainText("Ten second stream");
    await chooseThinking(page, "High");
    await expect
      .poll(() => savedChoice(client, bot.id))
      .toEqual({ provider: "mock", model: "ten-second-stream", thinkingOptionId: "high" });

    // The first message makes the agent on that model and thinking level.
    await sendFirstMessage(page, "hello picker");
    const agentOf = async () => (await agentsOfBots(e2eWorkerClient))[0];
    expect(await agentOf()).toMatchObject({ model: "ten-second-stream", thinkingOptionId: "high" });
    await shot(page, "picker-chat-wide-vi");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, "picker-chat-phone-vi");
    await page.setViewportSize({ width: 1280, height: 720 });

    // Changed in the open chat, it is saved too.
    await chooseThinking(page, "Medium");
    await expect
      .poll(() => savedChoice(client, bot.id))
      .toEqual({ provider: "mock", model: "ten-second-stream", thinkingOptionId: "medium" });

    // After /clear the box opens on the Bot's choice, and so does the next agent.
    await page.getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    await expect(modelPill).toContainText("Ten second stream");
    await sendFirstMessage(page, "hello again");
    expect(await agentOf()).toMatchObject({
      model: "ten-second-stream",
      thinkingOptionId: "medium",
    });
    await expect(await savedChoice(client, bot.id)).toEqual({
      provider: "mock",
      model: "ten-second-stream",
      thinkingOptionId: "medium",
    });
  });

  test("a Bot with no model saved shows the default model's thinking level from the start, and saves nothing for it", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Fresh", icon: "🌱", provider: "mock" });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    const intro = page.getByTestId("bot-intro-composer");
    await expect(
      intro.getByTestId("combined-model-selector").filter({ visible: true }),
    ).toContainText("Five minute stream", { timeout: 30_000 });
    // The level control belongs to the model: it is there without picking the model again.
    await expect(
      intro.getByTestId("agent-thinking-selector").filter({ visible: true }),
    ).toBeVisible();
    // Nothing the user did not touch is saved.
    await page.waitForTimeout(1000);
    expect(await savedChoice(client, bot.id)).toEqual({
      provider: "mock",
      model: null,
      thinkingOptionId: null,
    });

    // After the first message and /clear the box opens the same way.
    await sendFirstMessage(page, "hello fresh");
    await page.getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    await expect(
      intro.getByTestId("agent-thinking-selector").filter({ visible: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    expect(await savedChoice(client, bot.id)).toMatchObject({
      model: null,
      thinkingOptionId: null,
    });
  });

  test("a Bot with no model saved keeps the level changed in its chat, with no error, and after /clear", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    // The Bot's profile names a provider and no model, as a Bot the user never configured.
    const bot = await client.createBot({ name: "Unset", icon: "⚪", provider: "mock" });
    expect(await savedChoice(client, bot.id)).toEqual({
      provider: "mock",
      model: null,
      thinkingOptionId: null,
    });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    // Nothing in the box is touched: the first message just goes.
    await sendFirstMessage(page, "hello unset");
    expect(await savedChoice(client, bot.id)).toMatchObject({ model: null });

    // The level changed in the chat belongs to the model the agent runs; both are saved.
    await chooseThinking(page, "Medium");
    await expect
      .poll(() => savedChoice(client, bot.id))
      .toEqual({ provider: "mock", model: "five-minute-stream", thinkingOptionId: "medium" });
    await expect(page.getByText(/chưa lưu được/)).toHaveCount(0);

    await page.getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    await sendFirstMessage(page, "hello again");
    expect(
      ((await agentsOfBots(e2eWorkerClient))[0] as { thinkingOptionId?: string }).thinkingOptionId,
    ).toBe("medium");
    expect(await savedChoice(client, bot.id)).toMatchObject({ thinkingOptionId: "medium" });
    await expect(page.getByText(/chưa lưu được/)).toHaveCount(0);
  });

  test("a mode picked before the first message is that agent's alone, even when the model is picked after it", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Moded", icon: "🛡️", provider: "mock" });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    const intro = page.getByTestId("bot-intro-composer");
    const modePill = intro.getByTestId("mode-control").filter({ visible: true });
    const modelPill = intro.getByTestId("combined-model-selector").filter({ visible: true });
    await expect(modePill).toContainText(/load test/i, { timeout: 30_000 });

    // The mode first, the model after it: saving the model must not take the mode back.
    await modePill.click();
    await page
      .getByText(/^approval test$/i)
      .filter({ visible: true })
      .last()
      .click();
    await expect(modePill).toContainText(/approval test/i);
    await modelPill.click();
    await page.getByTestId("model-row-mock-ten-second-stream").click();
    await expect
      .poll(() => savedChoice(client, bot.id))
      .toMatchObject({ model: "ten-second-stream" });
    await expect(modePill).toContainText(/approval test/i);

    await sendFirstMessage(page, "hello moded");
    const first = (await agentsOfBots(e2eWorkerClient))[0] as { currentModeId?: string };
    expect(first.currentModeId).toBe("approval-test");

    // After /clear the box is back on the Bot's own mode.
    await page.getByRole("textbox").last().fill("/clear");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0, { timeout: 30_000 });
    await expect(modePill).toContainText(/load test/i);
    await sendFirstMessage(page, "hello again");
    const second = (await agentsOfBots(e2eWorkerClient))[0] as { currentModeId?: string };
    expect(second.currentModeId).toBe("load-test");

    // Neither the chat's remembered choices nor the Bot's own keep the mode.
    const stored = await page.evaluate(readPreferenceValues);
    expect(JSON.stringify(stored)).not.toContain("approval-test");
  });

  test("a Bot's pick stays out of a new chat's remembered choice, and the other way round", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Apart", icon: "🧭", provider: "mock" });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    const modelPill = page
      .getByTestId("bot-intro-composer")
      .getByTestId("combined-model-selector")
      .filter({ visible: true });
    await modelPill.click();
    await page.getByTestId("model-row-mock-bursty-stream").click();
    await expect.poll(() => savedChoice(client, bot.id)).toMatchObject({ model: "bursty-stream" });

    // What the chat remembers is read where a new chat opens: the same app storage key.
    const chatRemembers = () =>
      page.evaluate(() => window.localStorage.getItem("@alp:create-agent-preferences"));
    expect(await chatRemembers()).not.toContain("bursty-stream");
    const botRemembers = await page.evaluate(readBotPreferenceValues);
    expect(JSON.stringify(botRemembers)).not.toContain("bursty-stream");
  });

  test("two Bots keep the words in the box and the pick apart", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const alpha = await client.createBot({ name: "Alpha", icon: "🅰️", provider: "mock" });
    const beta = await client.createBot({ name: "Beta", icon: "🅱️", provider: "mock" });
    await gotoAppShell(page);
    const box = () => page.getByTestId("bot-intro-composer").getByRole("textbox");
    const pill = () =>
      page.getByTestId("bot-intro-composer").getByTestId("combined-model-selector").filter({
        visible: true,
      });

    await (await waitForBotRow(page, alpha.id)).click();
    await expect(pill()).toBeVisible({ timeout: 30_000 });
    await pill().click();
    await page.getByTestId("model-row-mock-bursty-stream").click();
    await box().fill("words for alpha");
    await expect(pill()).toContainText("Bursty stream");

    await (await waitForBotRow(page, beta.id)).click();
    // An id is never reused, so it is "beta-2" after an earlier Beta was removed.
    await expect(page).toHaveURL(new RegExp(`/bot\\?id=${beta.id}$`));
    await expect(pill()).toBeVisible();
    await expect(box()).toHaveValue("");
    await expect(pill()).not.toContainText("Bursty stream");
    await pill().click();
    await page.getByTestId("model-row-mock-one-minute-stream").click();
    await expect(pill()).toContainText("One minute stream");

    await (await waitForBotRow(page, alpha.id)).click();
    await expect(box()).toHaveValue("words for alpha");
    await expect(pill()).toContainText("Bursty stream");
    expect(await savedChoice(client, alpha.id)).toMatchObject({ model: "bursty-stream" });
    expect(await savedChoice(client, beta.id)).toMatchObject({ model: "one-minute-stream" });
  });

  test("a slash command typed before the first message makes nothing and sends nothing", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Slash", icon: "⚡", provider: "mock" });
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    const box = page.getByTestId("bot-intro-composer").getByRole("textbox");
    await expect(box).toBeVisible({ timeout: 30_000 });
    await box.fill("/clear");
    await page.keyboard.press("Enter");
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("bot-chat")).toHaveCount(0);
    expect(await agentsOfBots(e2eWorkerClient)).toEqual([]);
  });

  test("a message that could not start stays in the box and goes when tried again", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    const bot = await client.createBot({ name: "Retry", icon: "🔁", provider: "mock" });
    // The Bot's directory is gone: the host cannot make its agent there.
    await rm(bot.directory, { recursive: true, force: true });
    await writeFile(bot.directory, "a file where the directory should be");
    await gotoAppShell(page);
    await (await waitForBotRow(page, bot.id)).click();
    const box = page.getByTestId("bot-intro-composer").getByRole("textbox");
    await expect(box).toBeVisible({ timeout: 30_000 });
    await box.fill("hello retry");
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-notice")).toBeVisible({ timeout: 30_000 });
    await shot(page, "picker-failed-vi");
    await expect(box).toHaveValue("hello retry");
    expect(await agentsOfBots(e2eWorkerClient)).toEqual([]);

    await rm(bot.directory, { force: true });
    await mkdir(bot.directory, { recursive: true });
    await page.getByTestId("bot-notice").getByRole("button").click();
    await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
    expect((await agentsOfBots(e2eWorkerClient)).length).toBe(1);
  });

  test("the first Bot has the same controls and saves its pick in its own profile", async ({
    page,
    e2eWorkerClient,
  }) => {
    const client = botApi(e2eWorkerClient);
    await gotoAppShell(page);
    await page.getByTestId("sidebar-bot").click();
    const modelPill = page
      .getByTestId("bot-intro-composer")
      .getByTestId("combined-model-selector")
      .filter({ visible: true });
    try {
      await expect(modelPill).toBeVisible({ timeout: 30_000 });
      await modelPill.click();
      // The first ready provider is the one an unset Bot starts on; the picker opens on it.
      await page.getByTestId("model-provider-mock").click();
      await page.getByTestId("model-row-mock-one-minute-stream").click();
      await expect
        .poll(() => savedChoice(client, "default"))
        .toMatchObject({ provider: "mock", model: "one-minute-stream" });
    } finally {
      // The first Bot's profile outlives this test: leave it as it was.
      await client.updateBot({
        id: "default",
        provider: null,
        model: null,
        thinkingOptionId: null,
      });
    }
  });
});
