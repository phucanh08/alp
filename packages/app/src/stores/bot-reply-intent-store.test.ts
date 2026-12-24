import { beforeEach, describe, expect, it } from "vitest";
import { BOT_REPLY_INTENT_TTL_MS, useBotReplyIntentStore } from "./bot-reply-intent-store";

const ask = { serverId: "h", botId: "devops", taskId: "t1" };

describe("bot reply intent", () => {
  beforeEach(() => useBotReplyIntentStore.setState({ intent: null }));

  it("is handed to the Bot it was meant for, once", () => {
    useBotReplyIntentStore.getState().request(ask, 1000);
    expect(useBotReplyIntentStore.getState().take("h", "devops", 1500)?.taskId).toBe("t1");
    expect(useBotReplyIntentStore.getState().take("h", "devops", 1600)).toBeNull();
  });

  it("stays for another Bot's screen and host", () => {
    useBotReplyIntentStore.getState().request(ask, 1000);
    expect(useBotReplyIntentStore.getState().take("h", "other", 1100)).toBeNull();
    expect(useBotReplyIntentStore.getState().take("x", "devops", 1100)).toBeNull();
    expect(useBotReplyIntentStore.getState().take("h", "devops", 1200)?.taskId).toBe("t1");
  });

  it("expires, so a tap that never reached the chat cannot pick a task later", () => {
    useBotReplyIntentStore.getState().request(ask, 1000);
    expect(
      useBotReplyIntentStore.getState().take("h", "devops", 1000 + BOT_REPLY_INTENT_TTL_MS + 1),
    ).toBeNull();
  });
});
