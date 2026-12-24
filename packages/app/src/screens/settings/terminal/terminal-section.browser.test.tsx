import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings";
import { TerminalSection } from "./terminal-section";

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function renderSection(): Promise<HTMLInputElement> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TerminalSection />
    </QueryClientProvider>,
  );
  await nextFrame();
  await nextFrame();
  const input = document.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
  expect(input).toBeTruthy();
  return input!;
}

describe("Settings › Terminal scrollback field", () => {
  afterEach(async () => {
    cleanup();
    await AsyncStorage.removeItem(APP_SETTINGS_KEY);
  });

  it("shows the saved value again after the user leaves invalid text in it", async () => {
    const input = await renderSection();
    const saved = input.value;
    expect(saved).toMatch(/^\d+$/);

    await userEvent.click(input);
    input.select();
    await userEvent.keyboard("abc");
    expect(input.value).toBe("abc");

    await userEvent.click(document.body);
    await nextFrame();
    expect(input.value).toBe(saved);
  });
});
