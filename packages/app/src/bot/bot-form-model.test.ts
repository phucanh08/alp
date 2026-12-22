import type { BotProfile } from "@alp/protocol/bots";
import { describe, expect, it, vi } from "vitest";
import { openBotForm } from "./bot-form-model";

function bot(overrides: Partial<BotProfile> = {}): BotProfile {
  return {
    id: "devops",
    name: "DevOps",
    icon: "🚀",
    specialty: "deploy and CI",
    provider: "claude",
    model: "opus",
    projects: ["/work/api", "/work/web"],
    directory: "/home/u/alp-bots/devops",
    ...overrides,
  };
}

describe("a form that creates a Bot", () => {
  it("needs a valid name and sends only what the user filled in", () => {
    const form = openBotForm({ mode: "create" });
    expect(form.getState().canSubmit).toBe(false);
    expect(form.getState().nameProblem).toBeNull();
    form.setName("  DevOps ");
    form.setSpecialty(" deploy ");
    expect(form.getState().canSubmit).toBe(true);
    expect(form.submission()).toEqual({
      kind: "create",
      request: { name: "DevOps", specialty: "deploy" },
    });
  });

  it("reports an empty name only after the user touched it, and blocks a bad icon", () => {
    const form = openBotForm({ mode: "create" });
    form.setName("x");
    form.setName("");
    expect(form.getState().nameProblem).toBe("empty");
    form.setName("Cafe");
    form.setIcon("not an emoji");
    expect(form.getState().iconInvalid).toBe(true);
    expect(form.getState().canSubmit).toBe(false);
    form.setIcon("☕");
    expect(form.submission()).toEqual({ kind: "create", request: { name: "Cafe", icon: "☕" } });
  });

  it("sends the projects and the model once picked, and nothing for a cleared model", () => {
    const form = openBotForm({ mode: "create" });
    form.setName("Ops");
    form.toggleProject("/work/api");
    form.toggleProject("/work/web");
    form.toggleProject("/work/api");
    form.setModel("codex", "gpt-5.4", "GPT 5.4");
    expect(form.submission()).toEqual({
      kind: "create",
      request: { name: "Ops", projects: ["/work/web"], provider: "codex", model: "gpt-5.4" },
    });
    form.clearModel();
    expect(form.submission()).toEqual({
      kind: "create",
      request: { name: "Ops", projects: ["/work/web"] },
    });
  });

  it("refuses a specialty over the limit", () => {
    const form = openBotForm({ mode: "create" });
    form.setName("Ops");
    form.setSpecialty("x".repeat(501));
    expect(form.getState().specialtyTooLong).toBe(true);
    expect(form.submission()).toBeNull();
  });
});

describe("a form that edits a Bot", () => {
  it("opens from the Bot it was given, unchanged and not submittable", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    const state = form.getState();
    expect(state).toMatchObject({
      botId: "devops",
      name: "DevOps",
      icon: "🚀",
      specialty: "deploy and CI",
      projects: ["/work/api", "/work/web"],
      provider: "claude",
      model: "opus",
      changed: false,
      canSubmit: false,
    });
    expect(form.submission()).toBeNull();
  });

  it("sends only the fields that changed, always to the Bot it opened with", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    form.setSpecialty("servers");
    form.toggleProject("/work/web");
    expect(form.submission()).toEqual({
      kind: "update",
      request: { id: "devops", specialty: "servers", projects: ["/work/api"] },
    });
  });

  it("clears the icon with null and the model with both fields null", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    form.setIcon("");
    form.clearModel();
    expect(form.submission()).toEqual({
      kind: "update",
      request: { id: "devops", icon: null, provider: null, model: null },
    });
  });

  it("does not count a retyped identical value as a change", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    form.setName("DevOps");
    form.setSpecialty("deploy and CI ");
    expect(form.getState().changed).toBe(false);
    expect(form.getState().canSubmit).toBe(false);
  });

  it("lets an unnamed Bot change its specialty without a name, but not rename it to nothing", () => {
    const form = openBotForm({ mode: "edit", bot: bot({ name: null }) });
    form.setSpecialty("servers");
    expect(form.getState().canSubmit).toBe(true);
    expect(form.submission()).toEqual({
      kind: "update",
      request: { id: "devops", specialty: "servers" },
    });
    form.setName("x");
    form.setName("");
    expect(form.getState().canSubmit).toBe(true);
    form.setName("  ");
    expect(form.submission()).toEqual({
      kind: "update",
      request: { id: "devops", specialty: "servers" },
    });
  });

  it("two forms never share values, so a late save of one cannot carry into the other", () => {
    const first = openBotForm({ mode: "edit", bot: bot({ id: "devops" }) });
    const second = openBotForm({ mode: "edit", bot: bot({ id: "cafe", name: "Cafe" }) });
    first.setSpecialty("servers");
    expect(second.getState().specialty).toBe("deploy and CI");
    expect(first.submission()).toEqual({
      kind: "update",
      request: { id: "devops", specialty: "servers" },
    });
    expect(second.submission()).toBeNull();
  });
});

describe("submitting", () => {
  it("locks the fields while a save is out and keeps the error after it fails", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    form.setSpecialty("servers");
    expect(form.beginSubmit()).toBe(true);
    expect(form.beginSubmit()).toBe(false);
    form.setSpecialty("changed while saving");
    expect(form.getState().specialty).toBe("servers");
    form.finishSubmit("Project is not a directory");
    expect(form.getState().submitError).toBe("Project is not a directory");
    expect(form.getState().canSubmit).toBe(true);
    form.setSpecialty("servers 2");
    expect(form.getState().submitError).toBeNull();
  });

  it("goes quiet once closed", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    const listener = vi.fn();
    form.subscribe(listener);
    form.close();
    form.setSpecialty("late");
    form.finishSubmit("late failure");
    expect(listener).not.toHaveBeenCalled();
    expect(form.submission()).toBeNull();
  });
});

describe("the model label", () => {
  it("is filled for the seeded model, and a model the user picked keeps its own", () => {
    const form = openBotForm({ mode: "edit", bot: bot() });
    expect(form.getState().modelLabel).toBe("claude · opus");
    form.applyModelLabel("Claude Opus");
    expect(form.getState().modelLabel).toBe("Claude Opus");
    form.setModel("codex", "gpt", "GPT");
    form.applyModelLabel("Claude Opus");
    expect(form.getState().modelLabel).toBe("GPT");
  });
});
