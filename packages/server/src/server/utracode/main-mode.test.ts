import { describe, expect, it } from "vitest";
import { BOT_METADATA_KEY, BOT_METADATA_VALUE } from "../agent/bot-tool-policy.js";
import {
  createUtracodeMainModeResolver,
  takeUtracodeModeOption,
  UTRACODE_MODE_LABEL,
  UTRACODE_MODE_OPTION_KEY,
  type UtracodeMainMode,
} from "./main-mode.js";

function resolver(input: {
  workspace?: Record<string, unknown> | null;
  enabledByDefault?: boolean;
  hostMode?: UtracodeMainMode;
}) {
  const lookups: { workspaceId?: string | null; cwd?: string }[] = [];
  const resolve = createUtracodeMainModeResolver({
    library: {
      enabledByDefault: async () => input.enabledByDefault ?? true,
      mainMode: async () => input.hostMode ?? "flexible",
    },
    workspaceMetadata: async (target) => {
      lookups.push(target);
      return input.workspace === null ? null : { metadata: input.workspace };
    },
  });
  return { resolve, lookups };
}

describe("UtraCode main mode resolver", () => {
  it("gives a Main in a UtraCode workspace the button, flexible unless the host chose otherwise", async () => {
    expect(await resolver({}).resolve({ labels: {}, workspaceId: "w1" })).toBe("flexible");
    expect(
      await resolver({ hostMode: "workflow-first" }).resolve({ labels: {}, workspaceId: "w1" }),
    ).toBe("workflow-first");
  });

  it("lets the workspace override the host, and the agent's own choice override both", async () => {
    const workspace = { utracodeMainMode: "workflow-first" };
    expect(await resolver({ workspace }).resolve({ labels: {}, workspaceId: "w1" })).toBe(
      "workflow-first",
    );
    expect(
      await resolver({ workspace, hostMode: "workflow-first" }).resolve({
        labels: { [UTRACODE_MODE_LABEL]: "flexible" },
        workspaceId: "w1",
      }),
    ).toBe("flexible");
    // An unknown workspace value falls back to the host.
    expect(
      await resolver({
        workspace: { utracodeMainMode: "fast" },
        hostMode: "workflow-first",
      }).resolve({ labels: {}, workspaceId: "w1" }),
    ).toBe("workflow-first");
  });

  it("gives no button to a Worker, the Bot, or an agent where UtraCode is off", async () => {
    const { resolve } = resolver({});
    expect(
      await resolve({ labels: { "paseo.utracode.depth": "1" }, workspaceId: "w1" }),
    ).toBeNull();
    expect(
      await resolve({
        labels: {},
        metadata: { [BOT_METADATA_KEY]: BOT_METADATA_VALUE },
        workspaceId: "w1",
      }),
    ).toBeNull();
    expect(
      await resolver({ workspace: { utracode: false } }).resolve({ labels: {}, workspaceId: "w1" }),
    ).toBeNull();
    expect(
      await resolver({ enabledByDefault: false }).resolve({ labels: {}, workspaceId: "w1" }),
    ).toBeNull();
    expect(
      await resolver({ workspace: null }).resolve({ labels: {}, workspaceId: "w1" }),
    ).toBeNull();
    expect(await resolve({ labels: {} })).toBeNull();
  });

  it("matches a draft by its directory", async () => {
    const { resolve, lookups } = resolver({});
    expect(await resolve({ labels: undefined, cwd: "/repo" })).toBe("flexible");
    expect(lookups).toEqual([{ workspaceId: undefined, cwd: "/repo" }]);
  });
});

describe("takeUtracodeModeOption", () => {
  it("splits the button's key from the provider's options", () => {
    expect(takeUtracodeModeOption({ fast_mode: true, [UTRACODE_MODE_OPTION_KEY]: true })).toEqual({
      rest: { fast_mode: true },
      value: true,
      present: true,
    });
    expect(takeUtracodeModeOption({ fast_mode: true })).toEqual({
      rest: { fast_mode: true },
      value: undefined,
      present: false,
    });
  });
});
