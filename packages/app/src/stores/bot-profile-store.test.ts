import AsyncStorage from "@react-native-async-storage/async-storage";
import { beforeEach, describe, expect, it } from "vitest";
import { useBotProfileStore, whenBotProfileHydrated } from "./bot-profile-store";

describe("bot profile store", () => {
  beforeEach(() => {
    useBotProfileStore.setState({
      name: null,
      icon: null,
      iconDecided: false,
      directoryByHost: {},
    });
  });

  it("keeps a validated, normalized name", () => {
    expect(useBotProfileStore.getState().setName('  "Mia"  ')).toBe(true);
    expect(useBotProfileStore.getState().name).toBe("Mia");
  });

  it("refuses an invalid name and keeps the previous one", () => {
    useBotProfileStore.getState().setName("Mia");
    expect(useBotProfileStore.getState().setName("   ")).toBe(false);
    expect(useBotProfileStore.getState().setName("x".repeat(100))).toBe(false);
    expect(useBotProfileStore.getState().name).toBe("Mia");
  });

  it("replaces the cached identity with the host's memory", () => {
    useBotProfileStore.getState().setName("Local");
    useBotProfileStore.getState().applyHostProfile({ name: "Cafe", icon: "☕", iconDecided: true });
    expect(useBotProfileStore.getState()).toMatchObject({
      name: "Cafe",
      icon: "☕",
      iconDecided: true,
    });
  });

  it("remembers the Bot directory per host", () => {
    useBotProfileStore.getState().setDirectory("a", "/home/u/alp-bot");
    useBotProfileStore.getState().setDirectory("b", "/srv/alp-bot");
    expect(useBotProfileStore.getState().directoryByHost).toEqual({
      a: "/home/u/alp-bot",
      b: "/srv/alp-bot",
    });
  });

  it("keeps a valid emoji and refuses other text", () => {
    expect(useBotProfileStore.getState().setIcon(" ☕ ")).toBe(true);
    expect(useBotProfileStore.getState().icon).toBe("☕");
    expect(useBotProfileStore.getState().iconDecided).toBe(true);
    expect(useBotProfileStore.getState().setIcon("coffee")).toBe(false);
    expect(useBotProfileStore.getState().icon).toBe("☕");
  });

  it("clears the icon on a blank value and settles the question on skip", () => {
    useBotProfileStore.getState().setIcon("☕");
    expect(useBotProfileStore.getState().setIcon("  ")).toBe(true);
    expect(useBotProfileStore.getState().icon).toBeNull();
    useBotProfileStore.setState({ iconDecided: false });
    useBotProfileStore.getState().skipIcon();
    expect(useBotProfileStore.getState()).toMatchObject({ icon: null, iconDecided: true });
  });

  it("loads a profile persisted before icons existed without losing it", async () => {
    await AsyncStorage.setItem(
      "bot-profile",
      JSON.stringify({
        state: { name: "Mây", directoryByHost: { a: "/home/u/alp-bot" } },
        version: 1,
      }),
    );
    await useBotProfileStore.persist.rehydrate();
    expect(useBotProfileStore.getState()).toMatchObject({
      name: "Mây",
      icon: null,
      iconDecided: false,
      directoryByHost: { a: "/home/u/alp-bot" },
    });
    await AsyncStorage.removeItem("bot-profile");
  });

  it("lets a sync wait for the persisted directory, so it does not ask the host to create it again", async () => {
    await AsyncStorage.setItem(
      "bot-profile",
      JSON.stringify({
        state: { name: null, directoryByHost: { a: "/home/u/alp-bot" } },
        version: 1,
      }),
    );
    const rehydrating = useBotProfileStore.persist.rehydrate();
    await whenBotProfileHydrated();
    await rehydrating;
    expect(useBotProfileStore.persist.hasHydrated()).toBe(true);
    expect(useBotProfileStore.getState().directoryByHost.a).toBe("/home/u/alp-bot");
    await AsyncStorage.removeItem("bot-profile");
  });
});
