/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { BotProfile } from "@alp/protocol/bots";
import { useBotListStore } from "@/stores/bot-list-store";
import { saveBotChoice, type BotChoice, type BotChoiceClient } from "./bot-choice";
import { introDraftKey, useFormInitialValues, useSaveTracker } from "./use-intro-choice";

const F1: BotChoice = { provider: "mock", model: "m1", thinkingOptionId: null };
const F2: BotChoice = { provider: "mock", model: "m1", thinkingOptionId: "high" };
const F3: BotChoice = { provider: "mock", model: "m3", thinkingOptionId: null };

function profileOf(choice: BotChoice): BotProfile {
  return {
    id: "devops",
    name: "D",
    icon: null,
    specialty: "",
    provider: choice.provider,
    model: choice.model,
    thinkingOptionId: choice.thinkingOptionId,
    projects: [],
    directory: "/b",
  };
}

/** A client whose answers the test releases by hand, in any order. */
function slowClient() {
  const waiting: Array<() => void> = [];
  const client: BotChoiceClient = {
    updateBot: (options) =>
      new Promise((resolve) => {
        waiting.push(() => resolve(profileOf(options as BotChoice & { id: string })));
      }),
  };
  return { client, release: (index: number) => waiting[index]() };
}

function mount(initial: BotChoice | null) {
  return renderHook(
    ({ profile }: { profile: BotChoice | null }) => {
      const tracker = useSaveTracker();
      const initialValues = useFormInitialValues(profile, tracker, null);
      return { tracker, initialValues };
    },
    { initialProps: { profile: initial } },
  );
}

beforeEach(() => useBotListStore.setState({ byHost: {}, edits: {} }));

describe("the form's opening values while saves are out", () => {
  it("keeps the user's last pick when the first save's answer comes after the second was asked", async () => {
    const { client, release } = slowClient();
    const view = mount(null);
    let one!: Promise<unknown>;
    let two!: Promise<unknown>;
    act(() => {
      view.result.current.tracker.begin(F1);
      one = saveBotChoice({ client, serverId: "s", botId: "devops", choice: F1 });
      view.result.current.tracker.begin(F2);
      two = saveBotChoice({ client, serverId: "s", botId: "devops", choice: F2 });
    });
    const formBefore = view.result.current.initialValues;
    await act(async () => {
      await Promise.resolve();
    });
    // The answer to F1 reaches the profile first.
    act(() => release(0));
    await act(async () => {
      await one;
    });
    view.rerender({ profile: F1 });
    expect(view.result.current.initialValues).toBe(formBefore);
    act(() => view.result.current.tracker.end());
    view.rerender({ profile: F1 });
    // One save is still out: the form is not rebuilt on F1 in the meantime.
    expect(view.result.current.initialValues).toBe(formBefore);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => release(1));
    await act(async () => {
      await two;
    });
    view.rerender({ profile: F2 });
    act(() => view.result.current.tracker.end());
    view.rerender({ profile: F2 });
    expect(view.result.current.initialValues).toBe(formBefore);
  });

  it("takes a change made elsewhere once no save is out", () => {
    const view = mount(F1);
    const before = view.result.current.initialValues;
    view.rerender({ profile: F3 });
    expect(view.result.current.initialValues).toEqual({
      provider: "mock",
      model: "m3",
      thinkingOptionId: null,
    });
    expect(view.result.current.initialValues).not.toBe(before);
  });

  it("does not take a change that arrives while a save is out, and takes it when the save lands", () => {
    const view = mount(F1);
    const before = view.result.current.initialValues;
    act(() => view.result.current.tracker.begin(F2));
    view.rerender({ profile: F3 });
    expect(view.result.current.initialValues).toBe(before);
    act(() => view.result.current.tracker.end());
    view.rerender({ profile: F3 });
    expect(view.result.current.initialValues).toMatchObject({ model: "m3" });
  });

  it("does not take the echo of the user's own last save", () => {
    const view = mount(F1);
    const before = view.result.current.initialValues;
    act(() => view.result.current.tracker.begin(F2));
    act(() => view.result.current.tracker.end());
    view.rerender({ profile: F2 });
    expect(view.result.current.initialValues).toBe(before);
  });
});

describe("the draft of a Bot's first message", () => {
  it("is one key per Bot, whichever host holds it, so words typed before the host is known go with it", () => {
    expect(introDraftKey("devops")).toBe(introDraftKey("devops"));
    expect(introDraftKey("devops")).not.toBe(introDraftKey("other"));
  });
});
