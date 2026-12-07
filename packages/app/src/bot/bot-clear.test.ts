import { describe, expect, it, vi } from "vitest";
import { resolveClientSlashCommand } from "@/client-slash-commands";
import { clearBotConversation } from "./bot-clear";

describe("clearBotConversation", () => {
  it("archives the conversation and then shows the empty state", async () => {
    const order: string[] = [];
    await clearBotConversation({
      archive: async () => void order.push("archive"),
      onCleared: () => order.push("cleared"),
    });
    expect(order).toEqual(["archive", "cleared"]);
  });

  it("leaves the chat as it was when archiving fails", async () => {
    const onCleared = vi.fn();
    await expect(
      clearBotConversation({
        archive: async () => {
          throw new Error("offline");
        },
        onCleared,
      }),
    ).rejects.toThrow("offline");
    expect(onCleared).not.toHaveBeenCalled();
  });

  it("is a client command, so the composer never forwards /clear to the provider", () => {
    expect(resolveClientSlashCommand({ text: "/clear", hasAttachments: false })).toMatchObject({
      name: "clear",
      execution: "immediate",
    });
  });
});
