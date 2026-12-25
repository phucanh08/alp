import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import {
  permissionCard,
  choosePermissionAction,
  waitForPermissionPrompt,
} from "../support/helpers/permissions";

const LONG_OPTION = "Use built-in relative date (recommended)";

/** Each action button's edges and icon width, against the edges of its card. */
async function actionEdges(page: Page) {
  const card = permissionCard(page);
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error("Permission card is not visible");
  const buttons = await card.getByRole("button").all();
  const edges = await Promise.all(
    buttons.map(async (button) => {
      const box = await button.boundingBox();
      const svg = button.locator("svg").first();
      const icon = await svg.boundingBox();
      const declaredWidth = Number(await svg.getAttribute("width"));
      if (!box || !icon) throw new Error("Permission action is not visible");
      return { left: box.x, right: box.x + box.width, iconWidth: icon.width, declaredWidth };
    }),
  );
  return { cardLeft: cardBox.x, cardRight: cardBox.x + cardBox.width, edges };
}

async function longOptionLayout(page: Page) {
  const choice = permissionCard(page).getByRole("button", { name: LONG_OPTION });
  const label = choice.getByText(LONG_OPTION, { exact: false });
  await expect(label).toContainText("seconds are possible on macOS 14.");
  const button = await choice.boundingBox();
  if (!button) throw new Error("Long option is not visible");
  return label.evaluate((element, box) => {
    // The words' boxes. A label keeps its spaces (white-space: pre-wrap), and a space at the end
    // of a wrapped line hangs a few pixels past the edge without drawing anything.
    const fragments: DOMRect[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of (node.textContent ?? "").matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        fragments.push(...Array.from(range.getClientRects()));
      }
    }
    const bounds = element.getBoundingClientRect();
    const lines = new Set(fragments.map((fragment) => Math.round(fragment.top)));
    return {
      fitsButtonBounds:
        bounds.left >= box.x &&
        bounds.right <= box.x + box.width &&
        bounds.top >= box.y &&
        bounds.bottom <= box.y + box.height,
      fitsLabelHeight: element.scrollHeight <= element.clientHeight,
      wrapsAcrossLines: lines.size > 1,
      fitsLabelBounds: fragments.every(
        (rect) =>
          rect.left >= bounds.left - 1 &&
          rect.right <= bounds.right + 1 &&
          rect.top >= bounds.top - 1 &&
          rect.bottom <= bounds.bottom + 1,
      ),
    };
  }, button);
}

for (const screen of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "a phone", width: 390, height: 844 },
]) {
  test(`long permission options wrap inside the card on ${screen.name}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: screen.width, height: screen.height });
    const session = await seedMockAgentWorkspace({
      repoPrefix: "permission-long-options-",
      title: "Long permission options",
      initialPrompt: "Emit a synthetic permission with long options.",
    });

    try {
      await openAgentRoute(page, session);
      await waitForPermissionPrompt(page, 120_000);
      await page.screenshot({
        path: test.info().outputPath(`permission-card-${screen.width}.png`),
      });

      const { cardLeft, cardRight, edges } = await actionEdges(page);
      expect(edges).toHaveLength(4);
      for (const edge of edges) {
        // The card is right-aligned, so a button too wide for it runs out past its left edge.
        expect(edge.left).toBeGreaterThanOrEqual(cardLeft);
        expect(edge.right).toBeLessThanOrEqual(cardRight);
        expect(edge.iconWidth).toBe(edge.declaredWidth);
      }
      expect(await longOptionLayout(page)).toEqual({
        fitsButtonBounds: true,
        fitsLabelHeight: true,
        wrapsAcrossLines: true,
        fitsLabelBounds: true,
      });

      await choosePermissionAction(page, LONG_OPTION);
      await expect(page.getByTestId("permission-request-question")).toHaveCount(0, {
        timeout: 30_000,
      });
    } finally {
      await session.cleanup();
    }
  });
}
