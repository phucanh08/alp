import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import type { AgentPermissionAction } from "@alp/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
