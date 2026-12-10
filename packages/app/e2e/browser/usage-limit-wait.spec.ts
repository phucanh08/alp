import { test, expect } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";

const TWO_HOURS_MS = 2 * 60 * 60_000;

test.describe("An agent that hit its usage limit", () => {
  test.describe.configure({ timeout: 120_000 });

  let subject: MockAgentWorkspace | null = null;

  test.afterEach(async () => {
    await subject?.cleanup();
    subject = null;
  });

  test("shows as waiting with the time it continues, until the wait is canceled", async ({
    page,
  }) => {
    subject = await seedMockAgentWorkspace({
      repoPrefix: "usage-limit-",
      title: "Limited agent",
      initialPrompt: `Please hit a usage limit that resets in ${TWO_HOURS_MS}ms.`,
    });
    await openAgentRoute(page, { workspaceId: subject.workspaceId, agentId: subject.agentId });

    const pill = page.getByTestId("background-work");
    await expect(pill).toContainText(/Usage limit · continues .*\d:\d\d/, { timeout: 30_000 });
    await expect(pill.getByTestId("status-waiting-ring")).toBeVisible();
    const waitingCount = page.getByTestId(
      `sidebar-workspace-waiting-count-${getServerId()}:${subject.workspaceId}`,
    );
    await expect(waitingCount).toHaveText("1");

    await pill.click();
    await expect(page.getByText("Usage limit reached", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Continues by itself at .*\d:\d\d/)).toBeVisible();

    await page.getByRole("button", { name: "Cancel Usage limit reached" }).click();
    await expect(pill).toHaveCount(0);
    await expect(waitingCount).toHaveCount(0);
  });
});
