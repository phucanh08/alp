import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { startSpecialistAgent, type BotAgentClient } from "../../src/bot/start-bot-agent";
import { gotoAppShell } from "../support/helpers/app";
import type { SeedDaemonClient } from "../support/helpers/seed-client";

// The daemon of these specs lives under a throwaway HOME: the developer's own `~/alp-bot` and
// `~/alp-bots` are never read or created.
const HOME = path.join(tmpdir(), `alp-bot-tasks-home-${process.pid}`);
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
  }): Promise<{ id: string; directory: string }>;
  deleteBot(id: string): Promise<void>;
  listBots(): Promise<{ id: string }[]>;
  listBotTasks(options?: { botId?: string }): Promise<{ tasks: BotTask[] }>;
  cancelBotTask(id: string): Promise<BotTask>;
  createBotTask(options: {
    botId: string;
    title: string;
    description?: string;
    clientTaskId?: string;
  }): Promise<BotTask>;
}
const botApi = (client: SeedDaemonClient) => client as unknown as BotClient;

interface SeedTask {
  botId: string;
  number: number;
  title: string;
  status: "queued" | "waiting_user" | "failed" | "done" | "cancelled";
  question?: string | null;
  questionId?: string | null;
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
async function seedTasks(tasks: SeedTask[]): Promise<void> {
  const alpHome = process.env.E2E_ALP_HOME;
  if (!alpHome) throw new Error("E2E_ALP_HOME is not set");
  const counters: Record<string, number> = {};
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
      questionId: task.questionId ?? null,
      waitingReason: task.waitingReason ?? null,
      result: task.status === "done" ? "Xong." : null,
      error: task.error ?? null,
      replies: task.replies ?? [],
      attempts: 1,
      createdAt: at(index),
      updatedAt: at(index),
      repliesAtQuestion: task.replies?.length ?? 0,
      run: null,
    };
  });
  await mkdir(path.join(alpHome, "bots"), { recursive: true });
  // Written whole and renamed in, as the daemon writes it, so it never reads half a file.
  const target = path.join(alpHome, "bots", "tasks.json");
  const staging = `${target}.seed`;
  await writeFile(staging, JSON.stringify({ version: 1, counters, tasks: stored }));
  await rename(staging, target);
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

async function makeDevops(client: SeedDaemonClient, model = "e2e-fast-stream", name = "DevOps") {
  return botApi(client).createBot({
    name,
    icon: "🚀",
    specialty: "deploy, CI and servers",
    provider: "mock",
    model,
  });
}

/** A Bot the daemon cannot open (its model does not exist), so its queue stays put and says why. */
const makeBlockedDevops = (client: SeedDaemonClient) => makeDevops(client, "no-such-model");

async function openBot(page: Page, id: string): Promise<void> {
  const row = page.getByTestId(`sidebar-bot-${id}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.getByTestId("bot-screen")).toBeVisible();
}

const row = (page: Page, number: number) => page.getByTestId(`bot-task-row-${number}`);
const group = (page: Page, id: string) => page.getByTestId(`bot-task-group-${id}`);

async function addTask(page: Page, title: string, description = ""): Promise<void> {
  await page.getByTestId("bot-tasks-add").click();
  await page.getByTestId("bot-task-form-title").fill(title);
  if (description) await page.getByTestId("bot-task-form-description").fill(description);
  await page.getByTestId("bot-task-form-submit").click();
  await expect(page.getByTestId("bot-task-form")).toHaveCount(0, { timeout: 30_000 });
}

async function rowAction(page: Page, number: number, action: string): Promise<void> {
  await page.getByTestId(`bot-task-menu-${number}`).click();
  await page.getByTestId(`bot-task-action-${action}-${number}`).click();
}

async function numbersOf(client: SeedDaemonClient, botId: string): Promise<number[]> {
  return (await tasksOf(client, botId)).map((task) => task.number);
}

async function replyTextsOf(
  client: SeedDaemonClient,
  botId: string,
  number: number,
): Promise<string[] | undefined> {
  const task = (await tasksOf(client, botId)).find((candidate) => candidate.number === number);
  return task?.replies.map((reply) => reply.text);
}

async function tasksOf(client: SeedDaemonClient, botId: string): Promise<BotTask[]> {
  return (await botApi(client).listBotTasks({ botId })).tasks;
}

test.describe("Bot tasks", () => {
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

  test("add, edit, do first, cancel and run again on a Bot the daemon cannot open", async ({
    page,
    e2eWorkerClient,
  }) => {
    await clearTasks();
    const bot = await makeBlockedDevops(e2eWorkerClient);
    await gotoAppShell(page);
    await openBot(page, bot.id);

    await expect(page.getByTestId("bot-tasks-empty")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("bot-tasks-column")).toBeVisible();
    await shot(page, "tasks-wide-empty");

    // A task with no title is refused in place and nothing is sent.
    await page.getByTestId("bot-tasks-add").click();
    await page.getByTestId("bot-task-form-submit").click();
    await expect(page.getByTestId("bot-task-form-title-field-error")).toBeVisible();
    await page.getByTestId("bot-task-form-cancel").click();

    await addTask(page, "Renew SSL");
    await addTask(page, "Add admin domain", "point admin.example.com at the new server");
    await addTask(page, "Turn on staging logs");

    // The daemon cannot open the Bot: the queue waits and says what the user can do.
    await expect(group(page, "queued")).toBeVisible();
    await expect(group(page, "queued").locator('[data-testid^="bot-task-row-"]')).toHaveCount(3);
    await expect(page.getByTestId("bot-tasks-blocked")).toContainText(
      "This Bot's model was not found",
      { timeout: 30_000 },
    );
    await expect(page.getByTestId("bot-tasks-open-bot")).toHaveCount(0);
    await shot(page, "tasks-wide-queued-blocked");

    // Edit.
    await rowAction(page, 2, "edit");
    await page.getByTestId("bot-task-form-title").fill("Add admin domain (www)");
    await page.getByTestId("bot-task-form-submit").click();
    await expect(page.getByTestId("bot-task-form")).toHaveCount(0, { timeout: 30_000 });
    await expect(row(page, 2)).toContainText("Add admin domain (www)");
    expect((await tasksOf(e2eWorkerClient, bot.id)).find((t) => t.number === 2)?.title).toBe(
      "Add admin domain (www)",
    );

    // Do first: #3 jumps the queue; the first task has no such action.
    await page.getByTestId("bot-task-menu-1").click();
    await expect(page.getByTestId("bot-task-action-first-1")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await rowAction(page, 3, "first");
    await expect.poll(() => numbersOf(e2eWorkerClient, bot.id)).toEqual([3, 1, 2]);
    await expect(
      group(page, "queued").locator('[data-testid^="bot-task-row-"]').first(),
    ).toHaveAttribute("data-testid", "bot-task-row-3");

    // Cancel a queued task: it moves to Done as Cancelled, and can run again.
    await rowAction(page, 1, "cancel");
    await expect(group(page, "done")).toContainText("Renew SSL");
    await expect(page.getByTestId("bot-task-status-1")).toHaveText("Cancelled");
    await rowAction(page, 1, "retry");
    await expect(group(page, "queued")).toContainText("Renew SSL");
    await expect(group(page, "done")).toHaveCount(0);
  });

  test("the sidebar counts what needs you, even for a Bot that was never opened", async ({
    page,
    e2eWorkerClient,
  }) => {
    const bot = await makeDevops(e2eWorkerClient);
    await seedTasks([
      {
        botId: bot.id,
        number: 14,
        title: "Deploy staging",
        status: "waiting_user",
        question: "There is a migration. Deploy?",
        createdBy: { kind: "agent", agentId: "main-1" },
      },
      {
        botId: bot.id,
        number: 15,
        title: "Clean old images",
        status: "waiting_user",
        question: null,
        waitingReason: "no_report",
      },
      {
        botId: bot.id,
        number: 16,
        title: "Drop old server",
        status: "waiting_user",
        question: null,
        waitingReason: "a_code_from_the_future",
      },
      {
        botId: bot.id,
        number: 17,
        title: "Add log shipping",
        status: "failed",
        error: "The provider refused the request",
      },
      { botId: bot.id, number: 18, title: "Rotate keys", status: "queued" },
      { botId: bot.id, number: 13, title: "Renew SSL", status: "done" },
    ]);
    await gotoAppShell(page);
    const sidebarRow = page.getByTestId(`sidebar-bot-${bot.id}`);
    await expect(sidebarRow).toBeVisible({ timeout: 30_000 });
    // No Bot screen was opened: the count comes from the same tasks as the column.
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("4", {
      timeout: 30_000,
    });
    await expect(sidebarRow).toHaveAttribute("aria-label", /4 tasks need you/);
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveCount(1);

    await sidebarRow.click();
    await expect(group(page, "needs_you").locator('[data-testid^="bot-task-row-"]')).toHaveCount(4);
    // Where it came from: a Main, by name when known, else just "Main".
    await expect(row(page, 14)).toContainText("#14 · Main gave it");
    // The daemon's own reasons are translated; a code this app does not know is a plain wait.
    await expect(page.getByTestId("bot-task-note-15")).toHaveText(
      "The Bot stopped without reporting a result",
    );
    await expect(page.getByTestId("bot-task-note-16")).toHaveText("Waiting for you");
    await expect(page.getByTestId("bot-task-note-16")).not.toContainText("future");
    // A failed task says why, and can run again.
    await expect(page.getByTestId("bot-task-note-17")).toHaveText(
      "The provider refused the request",
    );
    await expect(page.getByTestId("bot-task-status-17")).toHaveText("Failed");
    await shot(page, "tasks-wide-needs-you");

    // The row of a task with a question opens its detail from the menu.
    await rowAction(page, 14, "details");
    await expect(page.getByTestId("bot-task-detail-question")).toContainText("Deploy?");
    await shot(page, "tasks-wide-detail");
    await page.getByTestId("bot-task-detail-close").click();

    await rowAction(page, 17, "retry");
    await expect(group(page, "queued")).toContainText("Add log shipping");
    await expect(page.getByTestId("sidebar-bot-needs-user")).toHaveText("3");
  });

  test("answering #17 sends the answer to #17 only, once", async ({ page, e2eWorkerClient }) => {
    const bot = await makeDevops(e2eWorkerClient);
    await seedTasks([
      {
        botId: bot.id,
        number: 14,
        title: "Deploy staging",
        status: "waiting_user",
        question: "Deploy to staging?",
      },
      {
        botId: bot.id,
        number: 17,
        title: "Delete old server",
        status: "waiting_user",
        question: "Delete ci-old for good?",
      },
    ]);
    await gotoAppShell(page);
    await openBot(page, bot.id);
    // Without a chat there is nothing to answer in: the row opens its detail instead.
    await page.getByTestId("bot-task-press-17").click();
    await expect(page.getByTestId("bot-task-detail-question")).toContainText("Delete ci-old");
    await page.getByTestId("bot-task-detail-close").click();
    await expect(page.getByTestId("bot-reply-chip")).toHaveCount(0);

    await page.getByTestId("bot-intro-composer").getByRole("textbox").fill("hello");
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
    await expect(row(page, 17)).toBeVisible();
    await shot(page, "tasks-wide-two-waiting");

    await page.getByTestId("bot-task-press-17").click();
    // The chip names the question the Bot asked, not the task title.
    await expect(page.getByTestId("bot-reply-chip")).toContainText(
      "Reply to #17 · Delete ci-old for good?",
    );
    await shot(page, "tasks-wide-reply-chip");

    // The chip can be dropped; picking the task again brings it back.
    await page.getByTestId("bot-reply-chip").click();
    await expect(page.getByTestId("bot-reply-chip")).toHaveCount(0);
    await page.getByTestId("bot-task-press-17").click();
    await expect(page.getByTestId("bot-reply-chip")).toBeVisible();

    // Two Enters in a row are one answer.
    await page.getByRole("textbox").last().fill("yes, delete it");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bot-reply-chip")).toHaveCount(0, { timeout: 30_000 });

    await expect.poll(() => replyTextsOf(e2eWorkerClient, bot.id, 17)).toEqual(["yes, delete it"]);
    expect(await replyTextsOf(e2eWorkerClient, bot.id, 14)).toEqual([]);
    await expect(page.getByTestId("bot-task-status-14")).toHaveText("Needs you");
  });

  test("the reply chip stays in sight in fullscreen, and Stop stays while the Bot works", async ({
    page,
    e2eWorkerClient,
  }) => {
    const bot = await botApi(e2eWorkerClient).createBot({
      name: "Slow",
      provider: "mock",
      model: "ten-second-stream",
    });
    await seedTasks([
      {
        botId: bot.id,
        number: 3,
        title: "Delete old server",
        status: "waiting_user",
        question: "?",
      },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAppShell(page);
    await page.getByTestId("menu-button").first().click();
    await page.getByTestId(`sidebar-bot-${bot.id}`).click();
    await page.getByTestId("bot-intro-composer").getByRole("textbox").fill("hello");
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });

    await page.getByTestId("bot-tasks-open").click();
    await page.getByTestId("bot-task-press-3").click();
    await expect(page.getByTestId("bot-reply-chip")).toBeVisible();

    // The Bot is mid-turn: the composer still offers Stop. Pressing it stops the turn and sends
    // no answer, and the chip stays.
    const stop = page.getByRole("button", { name: "Stop agent", exact: true });
    await expect(stop).toBeVisible({ timeout: 30_000 });
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 30_000 });
    expect(await replyTextsOf(e2eWorkerClient, bot.id, 3)).toEqual([]);
    await expect(page.getByTestId("bot-reply-chip")).toBeVisible();

    await page.getByRole("textbox").last().fill("line one\nline two\nline three\nline four");
    const fullscreen = page.getByRole("button", { name: "Fullscreen", exact: true });
    await expect(fullscreen).toBeVisible();
    await fullscreen.click();
    await expect(page.getByRole("button", { name: "Exit fullscreen", exact: true })).toBeVisible();
    await expect(page.getByTestId("bot-reply-chip")).toBeVisible();
    await shot(page, "tasks-compact-fullscreen-chip");
  });

  test("a screen too narrow for the column puts the same tasks in a sheet", async ({
    page,
    e2eWorkerClient,
  }) => {
    const bot = await makeDevops(e2eWorkerClient);
    await seedTasks([
      { botId: bot.id, number: 1, title: "Deploy staging", status: "waiting_user", question: "?" },
      { botId: bot.id, number: 2, title: "Rotate keys", status: "queued" },
    ]);

    // A medium window: the sidebar is docked, so there is no room beside the chat for 320 more.
    await page.setViewportSize({ width: 900, height: 800 });
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-column")).toHaveCount(0);
    const opener = page.getByTestId("bot-tasks-open");
    await expect(opener).toContainText("1");
    await opener.click();
    await expect(page.getByTestId("bot-tasks-sheet")).toBeVisible();
    await expect(row(page, 1)).toBeVisible();
    await shot(page, "tasks-medium-sheet");
    await page.keyboard.press("Escape");

    // A phone.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByTestId("menu-button").first().click();
    await page.getByTestId(`sidebar-bot-${bot.id}`).click();
    await expect(page.getByTestId("bot-tasks-open")).toBeVisible({ timeout: 30_000 });
    await shot(page, "tasks-compact-closed");
    await page.getByTestId("bot-tasks-open").click();
    await expect(row(page, 2)).toBeVisible();
    await shot(page, "tasks-compact-sheet");
    await page.getByTestId("bot-task-menu-2").click();
    await shot(page, "tasks-compact-menu");
  });

  test("the column folds away and stays folded", async ({ page, e2eWorkerClient }) => {
    await clearTasks();
    const bot = await makeDevops(e2eWorkerClient);
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-column")).toBeVisible();
    await page.getByTestId("bot-tasks-toggle").click();
    await expect(page.getByTestId("bot-tasks-column")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("bot-screen")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("bot-tasks-column")).toHaveCount(0);
    await page.getByTestId("bot-tasks-toggle").click();
    await expect(page.getByTestId("bot-tasks-column")).toBeVisible();
  });
});

test.describe("Bot tasks open the Bot by themselves", () => {
  test.describe.configure({ timeout: 120_000 });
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
  });

  test("a task added to a Bot that was never opened runs without a message", async ({
    page,
    e2eWorkerClient,
  }) => {
    await clearTasks();
    const bot = await makeDevops(e2eWorkerClient);
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-empty")).toBeVisible({ timeout: 30_000 });

    await addTask(page, "Renew SSL");
    // The card that asked the user to open the Bot is gone for good: Alp opens it.
    await expect(page.getByTestId("bot-tasks-blocked")).toHaveCount(0);
    // The queued task leaves the queue by itself, with no message sent from this screen.
    await expect(group(page, "queued")).toHaveCount(0, { timeout: 60_000 });
    await expect(row(page, 1)).toBeVisible();
    await expect
      .poll(async () => (await tasksOf(e2eWorkerClient, bot.id))[0]?.status)
      .not.toBe("queued");
  });

  test("a message sent while the daemon opens the Bot reaches the one agent, once", async ({
    page,
    e2eWorkerClient,
  }) => {
    await clearTasks();
    // Its own name, so an agent a Bot of an earlier test opened late is never counted here.
    const bot = await makeDevops(e2eWorkerClient, "e2e-fast-stream", "Racer");
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-empty")).toBeVisible({ timeout: 30_000 });

    // The message is typed first and the task added right before sending, so the send meets the
    // daemon opening the Bot. Which side wins is the daemon's timing: the unit tests pin both paths.
    await page
      .getByTestId("bot-intro-composer")
      .getByRole("textbox")
      .fill("hello at the same time");
    await addTask(page, "Renew SSL");
    // The box stays while it holds words, even if the daemon opened the Bot meanwhile.
    await page.getByTestId("bot-send").click();
    await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
    // Whoever got there first, nothing failed.
    await expect(page.getByTestId("bot-notice")).toHaveCount(0);
    const botAgentIds = async (): Promise<string[]> => {
      const { entries } = await e2eWorkerClient.fetchAgents();
      return entries
        .map((entry) => entry.agent)
        .filter((agent) => agent.metadata?.["alp.bot-id"] === bot.id)
        .map((agent) => agent.id);
    };
    await expect.poll(async () => (await botAgentIds()).length).toBe(1);
    const [agentId] = await botAgentIds();
    const timesInHistory = async (): Promise<number> => {
      const timeline = await e2eWorkerClient.fetchAgentTimeline(agentId, { limit: 200 });
      // The agent's title is taken from its first message, so count the message entries only.
      return (
        JSON.stringify(timeline).split('"type":"user_message","text":"hello at the same time"')
          .length - 1
      );
    };
    // The message is in the one agent's history once, whichever side created the agent.
    await expect.poll(timesInHistory).toBe(1);
  });

  test("the app joins the agent the daemon opened first, with the real client", async ({
    e2eWorkerClient,
  }) => {
    await clearTasks();
    const bot = await makeDevops(e2eWorkerClient, "e2e-fast-stream", "Joiner");
    // The daemon opens the Bot's agent for this task.
    await botApi(e2eWorkerClient).createBotTask({ botId: bot.id, title: "Renew SSL" });
    const botAgentIds = async (): Promise<string[]> => {
      const { entries } = await e2eWorkerClient.fetchAgents();
      return entries
        .map((entry) => entry.agent)
        .filter((agent) => agent.metadata?.["alp.bot-id"] === bot.id)
        .map((agent) => agent.id);
    };
    await expect.poll(async () => (await botAgentIds()).length, { timeout: 30_000 }).toBe(1);
    const [daemonAgentId] = await botAgentIds();

    // The app's own create, as when the user's first message crosses the daemon's open: the real
    // client throws `AgentCreateError` and the app sends the text to that agent instead.
    const snapshot = await startSpecialistAgent({
      client: e2eWorkerClient as unknown as BotAgentClient,
      bot: {
        id: bot.id,
        name: "Joiner",
        specialty: "deploy, CI and servers",
        directory: bot.directory,
        provider: "mock",
        model: "e2e-fast-stream",
      },
      text: "joined by the app",
      clientMessageId: "11111111-1111-4111-8111-111111111111",
    });
    expect(snapshot.id).toBe(daemonAgentId);
    expect(await botAgentIds()).toEqual([daemonAgentId]);
    const timesInHistory = async (): Promise<number> => {
      const timeline = await e2eWorkerClient.fetchAgentTimeline(daemonAgentId, { limit: 200 });
      return (
        JSON.stringify(timeline).split('"type":"user_message","text":"joined by the app"').length -
        1
      );
    };
    await expect.poll(timesInHistory).toBe(1);
    // Let the turns end, so removing the Bot afterwards finds nothing running.
    await e2eWorkerClient.waitForFinish(daemonAgentId, 30_000);
  });

  test("tells the user what to do when the Bot's model is missing, in English", async ({
    page,
    e2eWorkerClient,
  }) => {
    await clearTasks();
    const bot = await makeBlockedDevops(e2eWorkerClient);
    await botApi(e2eWorkerClient).createBotTask({ botId: bot.id, title: "Renew SSL" });
    await gotoAppShell(page);
    await openBot(page, bot.id);
    const card = page.getByTestId("bot-tasks-blocked");
    await expect(card).toContainText("This Bot's model was not found", { timeout: 30_000 });
    await expect(card).toContainText("Choose a model its provider offers");
    await shot(page, "blocked-model-en");

    // The task is cancelled: the Bot has nothing queued, the daemon reports no block, and the card goes.
    await botApi(e2eWorkerClient).cancelBotTask(
      (await botApi(e2eWorkerClient).listBotTasks({ botId: bot.id })).tasks[0].id,
    );
    await expect(card).toHaveCount(0, { timeout: 10_000 });
  });
});

test.describe("Blocked Bot queues in Vietnamese", () => {
  test.use({ locale: "vi-VN" });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
  });

  test("the model card and the provider card read in Vietnamese", async ({
    page,
    e2eWorkerClient,
  }) => {
    await clearTasks();
    const bot = await makeBlockedDevops(e2eWorkerClient);
    await botApi(e2eWorkerClient).createBotTask({ botId: bot.id, title: "Gia hạn SSL" });
    await gotoAppShell(page);
    await openBot(page, bot.id);
    const card = page.getByTestId("bot-tasks-blocked");
    await expect(card).toContainText("Không tìm thấy model của Bot này", { timeout: 30_000 });
    await shot(page, "vi-blocked-model");

    // A Bot whose provider is not one the host has: the card names the provider, not the model.
    await botApi(e2eWorkerClient).deleteBot(bot.id);
    const other = await botApi(e2eWorkerClient).createBot({
      name: "Ops",
      icon: "🛠️",
      specialty: "ops",
      provider: "no-such-provider",
      model: null,
    });
    await botApi(e2eWorkerClient).createBotTask({ botId: other.id, title: "Gia hạn SSL" });
    await gotoAppShell(page);
    await openBot(page, other.id);
    await expect(page.getByTestId("bot-tasks-blocked")).toContainText(
      "Provider của Bot này chưa sẵn sàng",
      { timeout: 30_000 },
    );
    await shot(page, "vi-blocked-provider");
  });
});

test.describe("Bot tasks in Vietnamese", () => {
  test.use({ locale: "vi-VN" });

  test.afterEach(async ({ e2eWorkerClient }) => {
    const client = botApi(e2eWorkerClient);
    await clearTasks();
    for (const bot of await client.listBots()) {
      if (bot.id !== "default") await client.deleteBot(bot.id).catch(() => undefined);
    }
    await removeBotProjects(e2eWorkerClient);
  });

  test("the column reads in Vietnamese", async ({ page, e2eWorkerClient }) => {
    // A Bot the daemon cannot open, so the queued task stays queued while the page is read.
    const bot = await makeBlockedDevops(e2eWorkerClient);
    await seedTasks([
      {
        botId: bot.id,
        number: 14,
        title: "Deploy staging shop-api",
        status: "waiting_user",
        question: "Có một migration. Deploy nhé?",
        createdBy: { kind: "agent", agentId: "main-1" },
      },
      {
        botId: bot.id,
        number: 17,
        title: "Xoá server cũ",
        status: "waiting_user",
        waitingReason: "stopped",
      },
      {
        botId: bot.id,
        number: 19,
        title: "Bật log cho staging",
        status: "failed",
        error: "Hết hạn mức",
      },
      { botId: bot.id, number: 16, title: "Thêm tên miền admin", status: "queued" },
      { botId: bot.id, number: 13, title: "Gia hạn chứng chỉ SSL", status: "done" },
    ]);
    await gotoAppShell(page);
    await openBot(page, bot.id);
    await expect(page.getByTestId("bot-tasks-add")).toHaveText("Thêm việc", { timeout: 30_000 });
    await expect(group(page, "needs_you")).toContainText("Cần anh");
    await expect(page.getByTestId("bot-task-status-14")).toHaveText("Chờ anh");
    await expect(page.getByTestId("bot-task-note-17")).toHaveText(
      "Lượt làm việc bị dừng trước khi Bot báo kết quả",
    );
    await expect(group(page, "queued")).toContainText("Hàng chờ");
    await expect(group(page, "done")).toContainText("Đã xong");
    await shot(page, "vi-tasks-wide");
    await page.getByTestId("bot-task-menu-16").click();
    await shot(page, "vi-tasks-wide-menu");
  });
});

// A change of the system colour scheme rebuilds the screen and drops an open reply, so each theme
// runs the whole flow on its own.
function answeringSuite(scheme: "light" | "dark"): void {
  test.describe(`Answering when the Bot asks something else (${scheme})`, () => {
    test.use({ locale: "vi-VN", colorScheme: scheme });
    test.describe.configure({ timeout: 180_000 });

    test.beforeAll(async () => {
      await mkdir(HOME, { recursive: true });
    });

    test.afterEach(async ({ e2eWorkerClient }) => {
      await clearTasks();
      for (const bot of await botApi(e2eWorkerClient).listBots()) {
        if (bot.id !== "default")
          await botApi(e2eWorkerClient)
            .deleteBot(bot.id)
            .catch(() => undefined);
      }
      await removeBotProjects(e2eWorkerClient);
    });

    const LONG_QUESTION =
      "Em thấy có hai cách triển khai staging: chạy migration trước rồi mới đổi code, hoặc đổi code trước rồi chạy migration sau khi kiểm tra. Anh muốn em làm theo cách nào, và có cần em báo lại sau mỗi bước không?";

    async function startChat(page: Page): Promise<void> {
      await page.getByTestId("bot-intro-composer").getByRole("textbox").fill("xin chào");
      await page.getByTestId("bot-send").click();
      await expect(page.getByTestId("bot-chat")).toBeVisible({ timeout: 30_000 });
      // The turn has ended: the Bot's end of turn touches its tasks, and a file written while that
      // happens would be overwritten.
      await expect(page.getByText(/Đã làm việc trong/)).toBeVisible({ timeout: 30_000 });
    }

    const shotTheme = (page: Page, name: string) => shot(page, `${name}-${scheme}`);

    test("names the question on the chip, and keeps the text when the question changed", async ({
      page,
      e2eWorkerClient,
    }) => {
      const bot = await makeDevops(e2eWorkerClient);
      const repliesOf20 = () => replyTextsOf(e2eWorkerClient, bot.id, 20);
      const waiting = (number: number, title: string, question: string, questionId: string) => ({
        botId: bot.id,
        number,
        title,
        status: "waiting_user" as const,
        question,
        questionId,
      });
      await seedTasks([
        waiting(20, "Triển khai staging", "Triển khai lên staging nhé?", "qid-20-1"),
        waiting(21, "Dọn ảnh Docker", LONG_QUESTION, "qid-21-1"),
      ]);
      await gotoAppShell(page);
      await openBot(page, bot.id);
      await startChat(page);

      await test.step("the chip names the question, cut when it is long", async () => {
        await page.getByTestId("bot-task-press-20").click();
        await expect(page.getByTestId("bot-reply-chip")).toContainText(
          "Trả lời #20 · Triển khai lên staging nhé?",
        );
        await shotTheme(page, "vi-chip-short");
        await page.getByTestId("bot-task-press-21").click();
        const chip = page.getByTestId("bot-reply-chip");
        await expect(chip).toContainText("Trả lời #21 · Em thấy có hai cách");
        await expect(chip).toContainText("…");
        await expect(chip).not.toContainText("báo lại sau mỗi bước");
        // The whole question is for a screen reader and in the row's details.
        await expect(chip).toHaveAttribute("aria-label", new RegExp("báo lại sau mỗi bước"));
        await shotTheme(page, "vi-chip-long");
      });

      await test.step("another device answered and the Bot asked again: the text stays, nothing is sent", async () => {
        await page.getByTestId("bot-task-press-20").click();
        const box = page.getByRole("textbox").last();
        await box.fill("đồng ý");
        // What the daemon now holds: the other device's answer is saved and the Bot asks again.
        await seedTasks([
          {
            ...waiting(20, "Triển khai staging", "Chọn vùng nào?", "qid-20-2"),
            replies: [{ id: "other-device", text: "từ máy khác", at: "2026-12-22T10:05:00.000Z" }],
          },
          waiting(21, "Dọn ảnh Docker", LONG_QUESTION, "qid-21-1"),
        ]);
        await page.keyboard.press("Enter");
        await expect(page.getByText(/Bot đã hỏi câu khác/)).toBeVisible({ timeout: 15_000 });
        await shotTheme(page, "vi-question-changed");
        await expect(page.getByTestId("bot-reply-chip")).toContainText("Chọn vùng nào?", {
          timeout: 15_000,
        });
        await expect(box).toHaveValue("đồng ý");
        expect(await replyTextsOf(e2eWorkerClient, bot.id, 20)).toEqual(["từ máy khác"]);
      });

      await test.step("the second press sends it to the new question", async () => {
        await page.keyboard.press("Enter");
        await expect.poll(repliesOf20).toEqual(["từ máy khác", "đồng ý"]);
      });
    });

    test("keeps the reply when the screen is rebuilt by a theme change", async ({
      page,
      e2eWorkerClient,
    }) => {
      const bot = await makeDevops(e2eWorkerClient);
      await seedTasks([
        {
          botId: bot.id,
          number: 20,
          title: "Triển khai staging",
          status: "waiting_user",
          question: "Triển khai lên staging nhé?",
          questionId: "qid-20-1",
        },
      ]);
      await gotoAppShell(page);
      await openBot(page, bot.id);
      await startChat(page);
      await page.getByTestId("bot-task-press-20").click();
      const box = page.getByRole("textbox").last();
      await box.fill("đồng ý");
      // The system theme changes and the screen is built again.
      await page.emulateMedia({ colorScheme: scheme === "dark" ? "light" : "dark" });
      await expect(page.getByTestId("bot-reply-chip")).toContainText("Trả lời #20", {
        timeout: 15_000,
      });
      await expect(page.getByRole("textbox").last()).toHaveValue("đồng ý");
      await page.getByRole("button", { name: "Gửi câu trả lời cho #20" }).click();
      // The words reach the task, not the chat.
      await expect.poll(() => replyTextsOf(e2eWorkerClient, bot.id, 20)).toEqual(["đồng ý"]);
    });

    test("editing a waiting task says what it does, and the open chip does not send the text to chat", async ({
      page,
      e2eWorkerClient,
    }) => {
      const bot = await makeDevops(e2eWorkerClient);
      await seedTasks([
        {
          botId: bot.id,
          number: 20,
          title: "Triển khai staging",
          status: "waiting_user",
          question: "Triển khai lên staging nhé?",
          questionId: "qid-20-1",
        },
      ]);
      await gotoAppShell(page);
      await openBot(page, bot.id);
      await startChat(page);
      await page.getByTestId("bot-task-press-20").click();
      const box = page.getByRole("textbox").last();
      await box.fill("đồng ý");

      await rowAction(page, 20, "edit");
      await expect(page.getByTestId("bot-task-form-voids-question")).toContainText(
        "đưa việc này về đầu hàng",
      );
      await shotTheme(page, "vi-edit-waiting-note");
      await page.getByTestId("bot-task-form-title").fill("Triển khai staging và prod");
      await page.getByTestId("bot-task-form-submit").click();
      await expect(page.getByTestId("bot-task-form")).toHaveCount(0, { timeout: 30_000 });

      // The question no longer counts: the chip stays, the send is refused, the text stays.
      await expect(page.getByTestId("bot-reply-chip")).toBeVisible();
      await page.getByRole("textbox").last().focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByText(/không còn chờ câu trả lời|Bot đã hỏi câu khác/).first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("textbox").last()).toHaveValue("đồng ý");
      expect(await replyTextsOf(e2eWorkerClient, bot.id, 20)).toEqual([]);
    });

    test("adding the same task twice with one key makes one task", async ({ e2eWorkerClient }) => {
      const bot = await makeDevops(e2eWorkerClient, "no-such-model");
      const first = await botApi(e2eWorkerClient).createBotTask({
        botId: bot.id,
        title: "Gia hạn SSL",
        clientTaskId: "key-1",
      });
      // The answer was lost: the same key comes again, with other words.
      const again = await botApi(e2eWorkerClient).createBotTask({
        botId: bot.id,
        title: "Gia hạn SSL cho mọi tên miền",
        clientTaskId: "key-1",
      });
      expect(again.id).toBe(first.id);
      expect(await numbersOf(e2eWorkerClient, bot.id)).toEqual([first.number]);
    });

    test("the Bot screen reads as offline when its host drops", async ({
      page,
      e2eWorkerClient,
    }) => {
      const bot = await makeDevops(e2eWorkerClient);
      await gotoAppShell(page);
      await openBot(page, bot.id);
      // No chat yet, so the screen has only the host to go by.
      await page.context().setOffline(true);
      await expect(page.getByText(/đang ngoại tuyến/).first()).toBeVisible({ timeout: 60_000 });
      await shotTheme(page, "vi-bot-offline");
      await page.context().setOffline(false);
    });
  });
}

answeringSuite("light");
answeringSuite("dark");
