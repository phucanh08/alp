import { describe, expect, test } from "vitest";
import type { ProviderAlpToolsPolicy } from "@alp/protocol/provider-config";

import { isAlpToolEnabled, resolveAlpToolPolicy } from "./alp-tool-policy.js";

describe("Alp tool policy", () => {
  test("defaults to all Alp tools and resolves only the exact provider ID", () => {
    const customPolicy = {
      enabled: true,
      disabledTools: ["list_agents"],
    } satisfies ProviderAlpToolsPolicy;

    expect(
      resolveAlpToolPolicy("custom-claude", {
        claude: { paseoTools: { enabled: false } },
        "custom-claude": { paseoTools: customPolicy },
      }),
    ).toBe(customPolicy);
    expect(resolveAlpToolPolicy("other-custom", { claude: { paseoTools: customPolicy } })).toBe(
      undefined,
    );
    expect(isAlpToolEnabled(undefined, "list_agents")).toBe(true);
  });

  test("applies the provider gate and sparse disabled tools without filtering speak", () => {
    expect(isAlpToolEnabled({ enabled: false }, "list_agents")).toBe(false);
    expect(isAlpToolEnabled({ enabled: false }, "speak")).toBe(true);
    expect(isAlpToolEnabled({ enabled: true, disabledTools: ["list_agents"] }, "list_agents")).toBe(
      false,
    );
    expect(
      isAlpToolEnabled({ enabled: true, disabledTools: ["list_agents"] }, "create_agent"),
    ).toBe(true);
  });
});
