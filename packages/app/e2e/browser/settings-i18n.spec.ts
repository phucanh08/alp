import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import {
  clickSettingsBackToWorkspace,
  openHostSection,
  openSettingsSection,
} from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { runCommandCenterItem } from "../support/helpers/command-center";
import { buildSchedulesRoute } from "../../src/utils/host-routes";

test("Settings language selector switches General labels", async ({ page }) => {
  test.setTimeout(120_000);

  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsSection(page, "general");

  await expect(page.getByText("Language", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("menuitem", { name: "简体中文 - Simplified Chinese", exact: true }).click();

  await expect(page.getByText("语言", { exact: true }).first()).toBeVisible();
  const sidebar = page.getByTestId("settings-sidebar");
  for (const name of ["提供商", "工作区", "终端", "守护进程"]) {
    await expect(sidebar.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await sidebar.getByRole("button", { name: "聊天与面板", exact: true }).click();
  await expect(page.getByText("默认发送", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/智能体运行时，Enter/).first()).toBeVisible();
  await page.getByRole("button", { name: "发送快捷键: Enter", exact: true }).click();
  const modifiedEnter = page.getByRole("menuitem", { name: /^(Ctrl|⌘)\+Enter$/ });
  const shortcut = await modifiedEnter.innerText();
  await modifiedEnter.click();
  await expect(
    page.getByText(`智能体运行时，${shortcut} 会引导当前回合。Enter 会插入换行。`, { exact: true }),
  ).toBeVisible();
  await sidebar.getByRole("button", { name: "通用", exact: true }).click();

  await page.getByRole("button", { name: "简体中文", exact: true }).click();
  await page.getByRole("menuitem", { name: "English - 英语", exact: true }).click();

  await expect(page.getByText("Language", { exact: true }).first()).toBeVisible();
});

test("Settings language selector switches to Korean", async ({ page }) => {
  test.setTimeout(120_000);

  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsSection(page, "general");

  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("menuitem", { name: "한국어 - Korean", exact: true }).click();

  await expect(page.getByText("언어", { exact: true }).first()).toBeVisible();

  await clickSettingsBackToWorkspace(page);
  await expect(page.getByRole("button", { name: "예약", exact: true })).toBeVisible();
  await runCommandCenterItem(page, "예약");
  await expect(page).toHaveURL(/\/schedules/);

  await openSettings(page);
  await page.getByRole("button", { name: "한국어", exact: true }).click();
  await page.getByRole("menuitem", { name: "English - 영어", exact: true }).click();

  await expect(page.getByText("Language", { exact: true }).first()).toBeVisible();
});

test("Settings language selector translates the sidebar Workspaces header to French", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "settings-i18n-fr-" });

  try {
    await gotoAppShell(page);
    const workspacesTitle = page.getByTestId("sidebar-workspaces-section-header-title");
    await expect(workspacesTitle).toHaveText("Workspaces", { timeout: 30_000 });

    await openSettings(page);
    await openSettingsSection(page, "general");
    await page.getByRole("button", { name: "System", exact: true }).click();
    await page.getByRole("menuitem", { name: "Français - French", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Paramètres" })).toBeVisible();

    await gotoAppShell(page);
    await expect(workspacesTitle).toHaveText("Espaces de travail", { timeout: 30_000 });
    const displayPreferences = page.getByLabel("Préférences d’affichage", { exact: true });
    await expect(displayPreferences).toBeVisible();
    await displayPreferences.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Préférences d’affichage");
  } finally {
    await workspace.cleanup();
  }
});

test.describe("Korean schedule creation", () => {
  test.use({ locale: "ko-KR", timezoneId: "Asia/Seoul" });

  test("shows the selected cadence in Korean and preserves the cron expression", async ({
    page,
  }) => {
    await gotoAppShell(page);
    await page.getByTestId("sidebar-schedules").click();
    await expect(page.getByTestId("schedules-empty")).toContainText("아직 예약이 없습니다.");
    await expect(page.getByTestId("schedule-template-daily-standup")).toContainText(
      "일일 스탠드업",
    );
    await expect(page.getByTestId("schedule-template-daily-standup")).toContainText(
      "평일 오전 9:00",
    );
    const create = page.getByTestId("schedules-empty-new");
    await expect(create).toHaveText("직접 설정");
    await create.click();

    const frequency = page.getByTestId("schedule-frequency-trigger");
    await frequency.click();
    await page.getByTestId("schedule-frequency-weekdays").click();
    await expect(frequency).toContainText("평일");
    await expect(page.getByTestId("schedule-time-input")).toHaveValue("09:00");

    // Custom cron starts from the cadence picked above and previews it in Korean.
    await frequency.click();
    await page.getByTestId("schedule-frequency-custom").click();
    await expect(page.getByTestId("cadence-cron-expression")).toHaveValue("0 9 * * 1-5");
    await expect(page.getByText("평일 09:00 (Asia/Seoul)", { exact: true })).toBeVisible();
    await expect(page.getByTestId("schedule-form-submit")).toHaveText("예약 만들기");
  });
});

interface ScheduleSeedClient {
  scheduleCreate(input: {
    prompt: string;
    name: string;
    cadence: { type: "cron"; expression: string; timezone: string };
    target: {
      type: "new-agent";
      config: { provider: "mock"; cwd: string; model: string; modeId: string; title: string };
    };
    runOnCreate: boolean;
  }): Promise<{ schedule: { id: string } | null; error: string | null }>;
  scheduleDelete(input: { id: string }): Promise<{ error: string | null }>;
}

test.describe("Vietnamese schedule list on a phone", () => {
  test.use({ locale: "vi-VN", timezoneId: "Asia/Ho_Chi_Minh" });

  test("keeps the schedule name whole next to a long status label", async ({ page }) => {
    const workspace: SeededWorkspace = await seedWorkspace({
      repoPrefix: "schedule-vi-phone-",
      git: false,
    });
    const client = workspace.client as unknown as ScheduleSeedClient;
    const name = "Kiểm tra test";
    const created = await client.scheduleCreate({
      prompt: "Say hello from the scheduled agent.",
      name,
      cadence: { type: "cron", expression: "0 16 * * 5", timezone: "Asia/Ho_Chi_Minh" },
      target: {
        type: "new-agent",
        config: {
          provider: "mock",
          cwd: workspace.repoPath,
          model: "ten-second-stream",
          modeId: "load-test",
          title: name,
        },
      },
      runOnCreate: false,
    });
    try {
      expect(created.error).toBeNull();
      const id = created.schedule!.id;
      await page.setViewportSize({ width: 320, height: 640 });
      await gotoAppShell(page);
      await page.goto(buildSchedulesRoute());
      const row = page.getByTestId(`schedule-row-${id}`);
      await expect(row).toContainText("Đang hoạt động", { timeout: 30_000 });
      await expect(row).toContainText("Thứ Sáu hằng tuần lúc 16:00");
      const title = row.getByText(name, { exact: true });
      await expect(title).toBeVisible();
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
    } finally {
      if (created.schedule) {
        await client.scheduleDelete({ id: created.schedule.id });
      }
      await workspace.cleanup();
    }
  });
});

async function selectRussian(page: Page): Promise<void> {
  await page.getByRole("button", { name: "System", exact: true }).click();
  await page.getByRole("menuitem", { name: "Русский - Russian", exact: true }).click();
  await expect(page.getByText("Язык", { exact: true }).first()).toBeVisible();
}

test("Russian settings describe terminal hooks and workspace archiving in Russian", async ({
  page,
}) => {
  const serverId = getServerId();
  await gotoAppShell(page);
  await openSettings(page);
  await openSettingsSection(page, "general");
  await selectRussian(page);

  await test.step("Terminal settings explain agent hooks", async () => {
    await openHostSection(page, serverId, "terminals");
    await expect(page.getByText("Агенты в терминале", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("switch", { name: "Включить хуки для агентов в терминале" }),
    ).toBeVisible();
    await expect(
      page
        .getByTestId("host-page-terminal-agent-hooks-card")
        .getByText("Хуки будут добавлены в файлы конфигурации агентов."),
    ).toBeVisible();
  });

  await test.step("Workspace settings explain automatic archiving", async () => {
    await openHostSection(page, serverId, "workspaces");
    await expect(
      page.getByRole("switch", { name: "Архивировать рабочие пространства после слияния PR" }),
    ).toBeVisible();
    await expect(
      page
        .getByTestId("host-page-auto-archive-merged-workspaces-card")
        .getByText("без незафиксированных изменений"),
    ).toBeVisible();
  });
});
