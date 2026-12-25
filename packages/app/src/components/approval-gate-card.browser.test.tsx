import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import type { AgentPermissionAction } from "@alp/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { controlIconSize } from "@/components/ui/control-geometry";
import { ApprovalGateActions, ApprovalGateCard } from "./approval-gate-card";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const deny: AgentPermissionAction = {
  id: "reject",
  label: "Deny",
  behavior: "deny",
  variant: "danger",
  intent: "dismiss",
};
const allow: AgentPermissionAction = {
  id: "accept",
  label: "Accept",
  behavior: "allow",
  variant: "primary",
};

const mounted: { root: Root; container: HTMLDivElement }[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function mount(node: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push({ root, container });
  return within(container);
}

const migrateDetails = <span>npm run migrate</span>;

describe("ApprovalGateCard", () => {
  it("states the status in words and shows the action, the reason and its data", () => {
    const view = mount(
      <ApprovalGateCard
        status="Permission Required"
        title="Run the database migration"
        description="Changes the production schema"
        details={migrateDetails}
      />,
    );

    expect(view.getByText("Permission Required")).toBeTruthy();
    expect(view.getByText("Run the database migration")).toBeTruthy();
    expect(view.getByText("Changes the production schema")).toBeTruthy();
    expect(view.getByText("npm run migrate")).toBeTruthy();
  });

  it("leaves out the reason and the data well when the request has none", () => {
    const view = mount(<ApprovalGateCard status="Permission Required" title="Edit file" />);

    expect(view.getByText("Edit file")).toBeTruthy();
    expect(view.queryByText("Changes the production schema")).toBeNull();
  });
});

describe("ApprovalGateActions", () => {
  function mountActions(overrides: { respondingActionId?: string | null; isResponding?: boolean }) {
    const onAction = vi.fn<(action: AgentPermissionAction) => void>();
    const view = mount(
      <ApprovalGateActions
        actions={[deny, allow]}
        respondingActionId={overrides.respondingActionId ?? null}
        isResponding={overrides.isResponding ?? false}
        onAction={onAction}
      />,
    );
    return { view, onAction };
  }

  it("reports the pressed action to the caller, deny first and allow second", () => {
    const { view, onAction } = mountActions({});

    const buttons = view.getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Deny", "Accept"]);

    act(() => view.getByRole("button", { name: "Accept" }).click());
    act(() => view.getByRole("button", { name: "Deny" }).click());

    expect(onAction.mock.calls.map(([action]) => action.id)).toEqual(["accept", "reject"]);
  });

  it("keeps the e2e test ids the permission specs rely on", () => {
    const { view } = mountActions({});

    expect(view.getByTestId("permission-request-deny")).toBeTruthy();
    expect(view.getByTestId("permission-request-accept")).toBeTruthy();
    // e2e helpers anchor on this id and climb to its parent to find the card's buttons.
    expect(view.getByTestId("permission-request-question")).toBeTruthy();
  });

  it("ignores presses while a response is in flight", () => {
    const { view, onAction } = mountActions({ isResponding: true, respondingActionId: "accept" });

    act(() => view.getByTestId("permission-request-deny").click());

    expect(onAction).not.toHaveBeenCalled();
  });
});

describe("ApprovalGateActions inside a narrow row", () => {
  const LONG =
    "Use built-in relative date (recommended) - Delete WidgetUpdateAgeFormatStyle and its tests; the footer uses Text(date, style: .relative). Smallest change, proven to archive.";
  const SECOND_LONG =
    "Keep the custom style - Restore the missing strings and add one timeline entry per minute for the next 15 min. No custom type in the archive, wording preserved.";
  // A path or command has no space to break at.
  const UNBROKEN =
    "/Users/someone/projects/alp/packages/server/node_modules/.bin/some-very-long-command-name-without-any-space";

  const ROW_WIDTHS = [720, 320] as const;
  const rowStyles = new Map(ROW_WIDTHS.map((width) => [width, { width }]));

  function option(id: string, label: string): AgentPermissionAction {
    return { id, label, behavior: "allow", variant: "secondary" };
  }

  /** Mounts the actions in a row of `width` px and reads where each button and its parts sit. */
  function layout(actions: AgentPermissionAction[], width: (typeof ROW_WIDTHS)[number]) {
    const view = mount(
      <div style={rowStyles.get(width)}>
        <ApprovalGateActions
          actions={actions}
          respondingActionId={null}
          isResponding={false}
          onAction={vi.fn()}
        />
      </div>,
    );
    const row = view.getByTestId("permission-request-question").getBoundingClientRect();
    return view.getAllByRole("button").map((button) => {
      const box = button.getBoundingClientRect();
      // The icon's slot: tests draw icons as named spans, so measure the box the button gives it.
      const icon = button.firstElementChild?.getBoundingClientRect();
      if (!icon) throw new Error("An action has no icon");
      const label = Array.from(button.querySelectorAll("div")).find(
        (element) => element.childElementCount === 0 && element.textContent,
      );
      if (!label) throw new Error("An action has no label");
      const range = document.createRange();
      range.selectNodeContents(label);
      const lines = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));
      return {
        name: button.textContent,
        insideRow: box.left >= row.left - 0.5 && box.right <= row.right + 0.5,
        labelInsideButton:
          label.getBoundingClientRect().right <= box.right + 0.5 &&
          label.scrollWidth <= label.clientWidth + 1,
        iconKeepsItsSize: icon.width === controlIconSize.md && icon.height === controlIconSize.md,
        lines: lines.size,
        width: box.width,
        rowWidth: row.width,
      };
    });
  }

  for (const width of ROW_WIDTHS) {
    it(`wraps a long option inside the row at ${width}px, with its icon at full size`, () => {
      const [long, cancel] = layout([option("long", LONG), deny], width);
      expect(long).toMatchObject({
        insideRow: true,
        labelInsideButton: true,
        iconKeepsItsSize: true,
      });
      expect(long!.lines).toBeGreaterThan(1);
      expect(cancel).toMatchObject({ insideRow: true, iconKeepsItsSize: true, lines: 1 });
    });

    it(`fits several long options at once at ${width}px`, () => {
      const buttons = layout([option("long", LONG), option("second", SECOND_LONG), deny], width);
      for (const button of buttons) {
        expect(button).toMatchObject({
          insideRow: true,
          labelInsideButton: true,
          iconKeepsItsSize: true,
        });
      }
      expect(buttons[0]!.lines).toBeGreaterThan(1);
      expect(buttons[1]!.lines).toBeGreaterThan(1);
    });

    it(`breaks a path with no space inside the row at ${width}px`, () => {
      const [path] = layout([option("path", UNBROKEN), deny], width);
      expect(path).toMatchObject({
        insideRow: true,
        labelInsideButton: true,
        iconKeepsItsSize: true,
      });
      expect(path!.lines).toBeGreaterThan(1);
    });
  }

  it("keeps short options on one line, as wide as their words in a wide row and a narrow one", () => {
    const wide = layout([deny, allow], 720);
    const narrow = layout([deny, allow], 320);
    for (const button of [...wide, ...narrow]) {
      expect(button).toMatchObject({ insideRow: true, iconKeepsItsSize: true, lines: 1 });
    }
    for (const button of wide) expect(button.width).toBeLessThan(button.rowWidth / 4);
    expect(narrow.map((button) => button.width)).toEqual(wide.map((button) => button.width));
  });
});
