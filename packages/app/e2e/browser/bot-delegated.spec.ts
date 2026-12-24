import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { waitForPermissionPrompt } from "../support/helpers/permissions";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";
import { buildAgentRoute } from "../support/helpers/mock-agent";
import { gotoAppShell } from "../support/helpers/app";
import type { SeedDaemonClient } from "../support/helpers/seed-client";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

// The daemon of these specs lives under a throwaway HOME: the developer's own `~/alp-bot` and
// `~/alp-bots` are never read or created.
const HOME = path.join(tmpdir(), `alp-bot-delegated-home-${process.pid}`);
test.use({ e2eDaemonEnvironment: { HOME, USERPROFILE: HOME } });

// The daemon of these specs writes about 90 MB under HOME. It is this spec's own directory, so it
// goes when the file's tests end, passed or not.
test.afterAll(async () => {
  await rm(HOME, { recursive: true, force: true });
});

const SHOTS = process.env.E2E_BOT_SHOTS ?? "";

interface BotTask {
  id: string;
  botId: string;
  number: number;
  status: string;
  title: string;
  replies: { id: string; text: string }[];
}

/** The Bot calls of the daemon client that the seed client's type does not list. */
interface BotClient {
  createBot(options: {
    name: string;
    icon?: string | null;
    specialty?: string;
    provider?: string | null;
    model?: string | null;
    projects?: string[];
  }): Promise<{ id: string; directory: string }>;
  deleteBot(id: string): Promise<void>;
  listBots(): Promise<{ id: string }[]>;
  listBotTasks(options?: { botId?: string }): Promise<{ tasks: BotTask[] }>;
  cancelBotTask(id: string): Promise<BotTask>;
  createBotTask(options: {
    botId: string;
    title: string;
    callerAgentId?: string;
  }): Promise<BotTask>;
}
const botApi = (client: SeedDaemonClient) => client as unknown as BotClient;

interface SeedTask {
  botId: string;
  number: number;
  title: string;
  status: "queued" | "waiting_user" | "failed" | "done" | "cancelled";
  question?: string | null;
  waitingReason?: string | null;
  error?: string | null;
  createdBy?: { kind: "user" } | { kind: "agent"; agentId: string };
  replies?: { id: string; text: string; at: string }[];
}

/**
 * Writes the daemon's task file, which it reads on every request. A Bot that is not driven by a
 * live model cannot reach "waiting" or "failed" on its own, and these specs are about how those
 * states look and what the user can do with them.
 */
async function seedTasks(
  tasks: SeedTask[],
  options: { keepRunning?: boolean } = {},
): Promise<void> {
  const alpHome = process.env.E2E_ALP_HOME;
  if (!alpHome) throw new Error("E2E_ALP_HOME is not set");
  const counters: Record<string, number> = {};
  // A task the daemon is running stays as the daemon wrote it: it keeps its Bot busy.
  const kept = options.keepRunning ? await runningTasks(alpHome) : [];
  for (const task of kept) {
    counters[task.botId] = Math.max(counters[task.botId] ?? 0, task.number + 1);
  }
  const at = (index: number) => new Date(Date.UTC(2026, 11, 22, 10, 0, index)).toISOString();
  const stored = tasks.map((task, index) => {
    counters[task.botId] = Math.max(counters[task.botId] ?? 0, task.number + 1);
    return {
      id: `seed-${task.botId}-${task.number}`,
      botId: task.botId,
      number: task.number,
      title: task.title,
      description: "",
      createdBy: task.createdBy ?? { kind: "user" },
      status: task.status,
      question: task.question ?? null,
      waitingReason: task.waitingReason ?? null,
      result: task.status === "done" ? "Xong." : null,
      error: task.error ?? null,
      replies: task.replies ?? [],
      attempts: 1,
      createdAt: at(index),
      updatedAt: at(index),
      repliesAtQuestion: 0,
      run: null,
    };
  });
  await mkdir(path.join(alpHome, "bots"), { recursive: true });
  // Written whole and renamed in, as the daemon writes it, so it never reads half a file.
  const target = path.join(alpHome, "bots", "tasks.json");
  const staging = `${target}.seed`;
  await writeFile(staging, JSON.stringify({ version: 1, counters, tasks: [...kept, ...stored] }));
  await rename(staging, target);
}

async function runningTasks(alpHome: string): Promise<{ botId: string; number: number }[]> {
  const raw = await readFile(path.join(alpHome, "bots", "tasks.json"), "utf8").catch(() => null);
  if (!raw) return [];
  const file = JSON.parse(raw) as { tasks: { botId: string; number: number; status: string }[] };
  return file.tasks.filter((task) => task.status === "running");
}

async function removeBotProjects(client: SeedDaemonClient): Promise<void> {
  // The daemon opens a Bot's agent in the Bot's own directory, which makes a project. A Bot
  // deleted while that is going on has the project taken back by the daemon a moment later, so
  // wait for it to go; whatever is still there after that is removed so the next test starts clean.
  // The daemon reports real paths; a temp HOME is often a symlink (macOS keeps /var in /private).
  const home = await realpath(HOME);
  const underHome = async (): Promise<Set<string>> => {
    const { entries } = await client.fetchWorkspaces();
    return new Set(
      entries
        .filter((workspace) => (workspace.projectRootPath ?? "").startsWith(home))
        .map((workspace) => workspace.projectId),
    );
  };
  for (let attempt = 0; attempt < 25 && (await underHome()).size > 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  for (const projectId of await underHome()) {
    await client.removeProject(projectId).catch(() => undefined);
  }
}

async function clearTasks(): Promise<void> {
  await seedTasks([]);
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function makeDevops(client: SeedDaemonClient, projects: string[] = []) {
  return botApi(client).createBot({
    name: "DevOps",
    icon: "🚀",
    specialty: "deploy, CI and servers",
    provider: "mock",
    model: "e2e-fast-stream",
    projects,
  });
}

async function openBot(page: Page, id: string): Promise<void> {
  const row = page.getByTestId(`sidebar-bot-${id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.getByTestId("bot-screen")).toBeVisible();
}

const row = (page: Page, number: number) => page.getByTestId(`bot-task-row-${number}`);
const group = (page: Page, id: string) => page.getByTestId(`bot-task-group-${id}`);

/** Long enough that a poll of a few seconds would have shown a change by now. */
const QUIET_MS = 4500;

// The mock Bot stops at a synthetic permission box when its task says so.
const ASKS_PERMISSION = "emit a synthetic permission with long options";

test.describe("Bot tasks follow the daemon without polling", () => {
  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    // No task left, so the daemon has nothing to open a Bot for while the Bots are removed.
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
  });

  test("a task added by another client shows in the column and the sidebar at once", async ({
    page,
    e2eWorkerClient,
  }) => {
    const bot = await makeDevops(e2eWorkerClient);
    await seedTasks([]);
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-empty")).toBeVisible({ timeout: 30_000 });

    // A change that reaches the file but no RPC raises no event: nothing may appear by polling.
    await seedTasks([
      {
        botId: bot.id,
        number: 1,
        title: "Deploy staging",
        status: "waiting_user",
        question: "Deploy?",
      },
    ]);
    await page.waitForTimeout(QUIET_MS);
    await expect(row(page, 1)).toHaveCount(0);
    const badge = page.getByTestId("sidebar-bot-needs-user");
    await expect(badge).toHaveCount(0);

    // An RPC from another client does: the daemon pushes the Bot's tasks.
    await botApi(e2eWorkerClient).createBotTask({ botId: bot.id, title: "Renew SSL" });
    await expect(row(page, 1)).toBeVisible({ timeout: 3000 });
    await expect(row(page, 2)).toBeVisible({ timeout: 3000 });
    await expect(badge).toContainText("1", { timeout: 3000 });
    await shot(page, "live-column");
    // The queued task makes the daemon open the Bot; let that finish so the cleanup meets no open
    // in flight.
    const botHasAgent = async (): Promise<boolean> => {
      const { entries } = await e2eWorkerClient.fetchAgents();
      return entries.some((entry) => entry.agent.metadata?.["alp.bot-id"] === bot.id);
    };
    await expect.poll(botHasAgent).toBe(true);
  });
});

test.describe("The Main's delegated tasks", () => {
  test.describe.configure({ timeout: 120_000 });

  let main: MockAgentWorkspace | null = null;

  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    // No task left, so the daemon has nothing to open a Bot for while the Bots are removed.
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
    await main?.cleanup();
    main = null;
  });

  async function openMain(): Promise<MockAgentWorkspace> {
    main = await seedMockAgentWorkspace({
      repoPrefix: "bot-delegated-",
      title: "Main session",
      initialPrompt: "Finish this turn.",
    });
    await main.client.waitForFinish(main.agentId, 20_000);
    return main;
  }

  test("lists this session's tasks, follows their state, and opens the Bot to answer", async ({
    page,
    e2eWorkerClient,
  }) => {
    const bot = await makeDevops(e2eWorkerClient);
    const subject = await openMain();
    // The Bot needs an open chat to be answered in, as it does when it is working a task.
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await page.getByTestId("bot-intro-composer").getByRole("textbox").fill("hello");
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
    // The daemon hands an idle Bot its next queued task at once. A task of the user's that stops
    // at a permission box keeps the Bot busy, so the session's task stays queued until the test
    // moves it.
    const held = await botApi(e2eWorkerClient).createBotTask({
      botId: bot.id,
      title: ASKS_PERMISSION,
    });
    const heldStatus = async (): Promise<string | undefined> => {
      const { tasks } = await botApi(e2eWorkerClient).listBotTasks({ botId: bot.id });
      return tasks.find((task) => task.id === held.id)?.status;
    };
    await expect.poll(heldStatus).toBe("running");
    await seedTasks(
      [
        {
          botId: bot.id,
          number: 2,
          title: "Deploy staging shop-api",
          status: "queued",
          createdBy: { kind: "agent", agentId: subject.agentId },
        },
        {
          botId: bot.id,
          number: 3,
          title: "Another session's task",
          status: "waiting_user",
          question: "Not yours",
          createdBy: { kind: "agent", agentId: "some-other-main" },
        },
        { botId: bot.id, number: 4, title: "My own task", status: "queued" },
      ],
      { keepRunning: true },
    );
    // The first RPC makes the daemon push, and the app reads the file as the daemon sees it.
    await botApi(e2eWorkerClient).listBotTasks();
    await openAgentRoute(page, { workspaceId: subject.workspaceId, agentId: subject.agentId });
    const pill = page.getByTestId("delegated-tasks");
    await expect(pill).toContainText("1 task given", { timeout: 30_000 });
    await pill.click();
    const panel = page.getByTestId("delegated-tasks-panel");
    await expect(panel).toContainText("Deploy staging shop-api");
    await expect(panel).toContainText("DevOps · #2 · Queued");
    await expect(panel).not.toContainText("Another session");
    await expect(panel).not.toContainText("My own task");
    await shot(page, "delegated-given");
    await page.keyboard.press("Escape");

    // The task starts waiting for the user: only the file changes, then an RPC pushes it.
    // The held task goes with this write, so the daemon has nothing running or queued and stays
    // quiet: what the app shows next can only come from the RPC below.
    await seedTasks([
      {
        botId: bot.id,
        number: 2,
        title: "Deploy staging shop-api",
        status: "waiting_user",
        question: "There is a migration. Deploy?",
        createdBy: { kind: "agent", agentId: subject.agentId },
      },
    ]);
    await page.waitForTimeout(QUIET_MS);
    await expect(pill).toContainText("1 task given");
    await botApi(e2eWorkerClient).createBotTask({ botId: bot.id, title: "Unrelated" });
    await expect(pill).toContainText("DevOps · Needs you", { timeout: 3000 });
    await shot(page, "delegated-waiting");

    // Tapping the waiting task opens its Bot with the answer chip already on.
    await pill.click();
    await page.getByTestId(`delegated-task-seed-${bot.id}-2`).click();
    await expect(page.getByTestId("bot-screen")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("bot-reply-chip")).toContainText("#2", { timeout: 30_000 });
  });
});

test.describe("The Main's delegated tasks in Vietnamese", () => {
  test.use({ locale: "vi-VN" });
  test.describe.configure({ timeout: 120_000 });

  let main: MockAgentWorkspace | null = null;

  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    // No task left, so the daemon has nothing to open a Bot for while the Bots are removed.
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
    await main?.cleanup();
    main = null;
  });

  test("reads in Vietnamese at wide, 900px and 390px", async ({ page, e2eWorkerClient }) => {
    const bot = await makeDevops(e2eWorkerClient);
    main = await seedMockAgentWorkspace({
      repoPrefix: "bot-delegated-vi-",
      title: "Main",
      initialPrompt: "Finish this turn.",
    });
    await main.client.waitForFinish(main.agentId, 20_000);
    await seedTasks([
      {
        botId: bot.id,
        number: 14,
        title: "Deploy staging shop-api",
        status: "waiting_user",
        question: "Có một migration. Deploy nhé?",
        createdBy: { kind: "agent", agentId: main.agentId },
      },
    ]);
    await botApi(e2eWorkerClient).listBotTasks();
    await openAgentRoute(page, { workspaceId: main.workspaceId, agentId: main.agentId });
    const pill = page.getByTestId("delegated-tasks");
    await expect(pill).toContainText("DevOps · Chờ anh", { timeout: 30_000 });
    for (const [name, width, height] of [
      ["wide", 1280, 800],
      ["900", 900, 800],
      ["390", 390, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(pill).toBeVisible();
      await shot(page, `vi-delegated-${name}-pill`);
      await pill.click();
      // A narrow screen opens the list as a sheet with its own title; a wide one as a panel.
      if (width < 500) {
        await expect(page.getByText("Việc đã giao", { exact: true })).toBeVisible();
        await expect(page.getByText("DevOps · #14 · Chờ anh")).toBeVisible();
      } else {
        await expect(page.getByTestId("delegated-tasks-panel")).toContainText(
          "DevOps · #14 · Chờ anh",
        );
      }
      await shot(page, `vi-delegated-${name}-panel`);
      await page.keyboard.press("Escape");
    }

    // The same pill and list in the dark theme.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 1280, height: 800 });
    // The narrow sheet may still be on screen; opening the route again starts from a clean page.
    await openAgentRoute(page, { workspaceId: main.workspaceId, agentId: main.agentId });
    await expect(pill).toBeVisible({ timeout: 30_000 });
    await shot(page, "vi-delegated-dark-pill");
    await pill.click();
    await expect(page.getByTestId("delegated-tasks-panel")).toBeVisible();
    await shot(page, "vi-delegated-dark-panel");
  });
});

test.describe("A Bot waiting at a permission box", () => {
  test.describe.configure({ timeout: 180_000 });

  let main: MockAgentWorkspace | null = null;

  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
    await main?.cleanup();
    main = null;
  });

  async function giveTask(e2eWorkerClient: SeedDaemonClient): Promise<{ botId: string }> {
    main = await seedMockAgentWorkspace({
      repoPrefix: "bot-permission-",
      title: "Main session",
      initialPrompt: "Finish this turn.",
    });
    await main.client.waitForFinish(main.agentId, 20_000);
    // A Main can only give work to a Bot that looks after its project.
    const bot = await makeDevops(e2eWorkerClient, [main.cwd]);
    await botApi(e2eWorkerClient).createBotTask({
      botId: bot.id,
      title: ASKS_PERMISSION,
      callerAgentId: main.agentId,
    });
    return { botId: bot.id };
  }

  test("shows in the sidebar, the column and the Main's list, and clears once allowed", async ({
    page,
    e2eWorkerClient,
  }) => {
    const { botId } = await giveTask(e2eWorkerClient);
    await gotoAppShell(page);
    // The sidebar counts the Bot before its screen was ever opened.
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("1", { timeout: 60_000 });

    await test.step("the Main's list reads it as waiting for the user", async () => {
      await openAgentRoute(page, { workspaceId: main!.workspaceId, agentId: main!.agentId });
      const pill = page.getByTestId("delegated-tasks");
      await expect(pill).toContainText("DevOps · Needs you", { timeout: 30_000 });
      await pill.click();
      await expect(page.getByTestId("delegated-tasks-panel")).toContainText(
        "DevOps · #1 · Waiting for your permission",
      );
      await shot(page, "permission-main-strip");
      await page.keyboard.press("Escape");
    });

    await test.step("the column says what the Bot waits for, and the box is in the chat", async () => {
      await openBot(page, botId);
      await expect(page.getByTestId("bot-task-status-1")).toHaveText(
        "Waiting for your permission",
        { timeout: 30_000 },
      );
      await expect(group(page, "needs_you")).toContainText("Waiting for your permission");
      await waitForPermissionPrompt(page);
      await shot(page, "permission-column");
      // Pressing the row only shows the chat; the box is not drawn a second time.
      await page.getByTestId("bot-task-press-1").click();
      await expect(page.getByTestId("permission-request-question")).toHaveCount(1);
    });

    await test.step("allowing it clears the sidebar, the column and the Main's list", async () => {
      // The mock asks a question with its own options; the first one answers it.
      await page.getByText("No code change yet", { exact: false }).first().click();
      await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId("bot-task-status-1")).not.toHaveText(
        "Waiting for your permission",
      );
    });
  });

  test("still shows after the page is reloaded and after the connection drops and returns", async ({
    page,
    e2eWorkerClient,
  }) => {
    const { botId } = await giveTask(e2eWorkerClient);
    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("1", { timeout: 60_000 });
    await openBot(page, botId);
    await waitForPermissionPrompt(page);

    const expectEverywhere = async (): Promise<void> => {
      await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("1", { timeout: 30_000 });
      await expect(page.getByTestId("bot-task-status-1")).toHaveText(
        "Waiting for your permission",
        {
          timeout: 30_000,
        },
      );
      await waitForPermissionPrompt(page);
    };

    await test.step("after a reload, with the Bot screen opened first", async () => {
      await page.reload();
      await expect(page.getByTestId("bot-screen")).toBeVisible({ timeout: 30_000 });
      await expectEverywhere();
    });

    await test.step("after the connection drops and returns", async () => {
      await page.context().setOffline(true);
      await page.waitForTimeout(1500);
      await page.context().setOffline(false);
      await expectEverywhere();
    });

    await test.step("on the Main's list after a reload", async () => {
      await openAgentRoute(page, { workspaceId: main!.workspaceId, agentId: main!.agentId });
      await expect(page.getByTestId("delegated-tasks")).toContainText("DevOps · Needs you", {
        timeout: 30_000,
      });
      await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("1");
    });
  });
});

test.describe("A Bot waiting at a permission box in Vietnamese", () => {
  test.use({ locale: "vi-VN" });
  test.describe.configure({ timeout: 180_000 });

  let main: MockAgentWorkspace | null = null;

  test.beforeAll(async () => {
    await mkdir(HOME, { recursive: true });
  });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
    await main?.cleanup();
    main = null;
  });

  test("reads in Vietnamese in the sidebar, the column and the Main's list", async ({
    page,
    e2eWorkerClient,
  }) => {
    main = await seedMockAgentWorkspace({
      repoPrefix: "bot-permission-vi-",
      title: "Main",
      initialPrompt: "Finish this turn.",
    });
    await main.client.waitForFinish(main.agentId, 20_000);
    const bot = await makeDevops(e2eWorkerClient, [main.cwd]);
    await botApi(e2eWorkerClient).createBotTask({
      botId: bot.id,
      title: ASKS_PERMISSION,
      callerAgentId: main.agentId,
    });
    await gotoAppShell(page);
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("1", { timeout: 60_000 });
    await shot(page, "vi-permission-sidebar");
    await openAgentRoute(page, { workspaceId: main.workspaceId, agentId: main.agentId });
    const pill = page.getByTestId("delegated-tasks");
    await expect(pill).toContainText("DevOps · Chờ anh", { timeout: 30_000 });
    await pill.click();
    await expect(page.getByTestId("delegated-tasks-panel")).toContainText(
      "DevOps · #1 · Chờ anh cho phép",
    );
    await shot(page, "vi-permission-main-strip");
    await page.keyboard.press("Escape");
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-task-status-1")).toHaveText("Chờ anh cho phép", {
      timeout: 30_000,
    });
    await shot(page, "vi-permission-column");
  });
});

test.describe("The Main's list when the Bot is on another host", () => {
  test.use({ locale: "vi-VN" });
  test.describe.configure({ timeout: 180_000 });

  test("says where the Bot is and does not open it", async ({ page }) => {
    const otherHome = await mkdtemp(path.join(tmpdir(), "alp-bot-other-host-home-"));
    const other: IsolatedHostDaemon = await startIsolatedHostDaemon("bot-other-host", {
      environment: { ...process.env, HOME: otherHome, USERPROFILE: otherHome },
    });
    const workspace = await seedWorkspace({ repoPrefix: "bot-other-host-", port: other.port });
    try {
      const client = workspace.client;
      const agent = await client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Main on the other host",
        modeId: "load-test",
        model: "e2e-fast-stream",
        initialPrompt: "Finish this turn.",
      });
      await client.waitForFinish(agent.id, 20_000);
      // A Bot the daemon cannot open (no such model) stays without an agent, so no host holds it yet.
      const bot = await botApi(client).createBot({
        name: "DevOps",
        icon: "🚀",
        specialty: "deploy",
        provider: "mock",
        model: "no-such-model",
        projects: [workspace.repoPath],
      });
      await botApi(client).createBotTask({
        botId: bot.id,
        title: "Deploy staging",
        callerAgentId: agent.id,
      });

      await gotoAppShell(page);
      await addConnectedHostAndReload(page, {
        serverId: other.serverId,
        label: "Máy phụ",
        port: other.port,
        destination: buildAgentRoute(workspace.workspaceId, agent.id, other.serverId),
      });
      const pill = page.getByTestId("delegated-tasks");
      await expect(pill).toBeVisible({ timeout: 60_000 });
      const before = page.url();
      await pill.click();
      await page
        .getByTestId("delegated-tasks-panel")
        .locator('[data-testid^="delegated-task-"]')
        .first()
        .click();
      await expect(
        page.getByText(/Bot của việc này ở máy Máy phụ, còn app .* Mở Alp trên máy Máy phụ/),
      ).toBeVisible({
        timeout: 10_000,
      });
      await shot(page, "vi-other-host-toast");
      expect(page.url()).toBe(before);
    } finally {
      await workspace.cleanup();
      await other.close();
      await rm(otherHome, { recursive: true, force: true });
    }
  });
});
