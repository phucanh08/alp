/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { botFormPreferences } from "@/create-agent-preferences/bot-scope";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import { createAgentPreferencesService } from "@/create-agent-preferences/service";
import { FormPreferencesScopeProvider, useFormPreferences } from "./use-form-preferences";

function wrapper(scope?: { key: string; serverId: string; botId: string }) {
  const queryClient = new QueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      {scope ? (
        <FormPreferencesScopeProvider
          scopeKey={scope.key}
          backend={botFormPreferences(scope.serverId, scope.botId)}
        >
          {children}
        </FormPreferencesScopeProvider>
      ) : (
        children
      )}
    </QueryClientProvider>
  );
}

const withFastCodex = (current: FormPreferences): FormPreferences => ({
  ...current,
  providerPreferences: { codex: { options: { service_tier: "fast" } } },
});

describe("form preferences inside a Bot's scope", () => {
  it("writes to the Bot's own store and leaves the chat's alone, in both directions", async () => {
    const queryClient = new QueryClient();
    const shared = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const inScope = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <FormPreferencesScopeProvider
          scopeKey="bot:s1:hook"
          backend={botFormPreferences("s1", "hook")}
        >
          {children}
        </FormPreferencesScopeProvider>
      </QueryClientProvider>
    );

    const chat = renderHook(() => useFormPreferences(), { wrapper: shared });
    const bot = renderHook(() => useFormPreferences(), { wrapper: inScope });
    await waitFor(() => {
      expect(chat.result.current.isLoading).toBe(false);
      expect(bot.result.current.isLoading).toBe(false);
    });

    await act(async () => {
      await bot.result.current.updatePreferences({ provider: "codex" });
    });
    expect(bot.result.current.preferences.provider).toBeUndefined();
    expect(chat.result.current.preferences.provider).toBeUndefined();
    expect((await createAgentPreferencesService.load()).provider).toBeUndefined();

    await act(async () => {
      await chat.result.current.updatePreferences({ provider: "claude" });
    });
    await waitFor(() => expect(chat.result.current.preferences.provider).toBe("claude"));
    expect(bot.result.current.preferences.provider).toBeUndefined();
    await createAgentPreferencesService.update({ provider: undefined });
  });

  it("gives two Bots two stores", async () => {
    const one = renderHook(() => useFormPreferences(), {
      wrapper: wrapper({ key: "bot:s1:one", serverId: "s1", botId: "one" }),
    });
    const two = renderHook(() => useFormPreferences(), {
      wrapper: wrapper({ key: "bot:s1:two", serverId: "s1", botId: "two" }),
    });
    await waitFor(() => expect(one.result.current.isLoading).toBe(false));
    await waitFor(() => expect(two.result.current.isLoading).toBe(false));
    await act(async () => {
      await one.result.current.updatePreferences(withFastCodex);
    });
    await waitFor(() =>
      expect(one.result.current.preferences.providerPreferences?.codex).toEqual({
        options: { service_tier: "fast" },
      }),
    );
    expect(two.result.current.preferences.providerPreferences?.codex).toBeUndefined();
  });
});
