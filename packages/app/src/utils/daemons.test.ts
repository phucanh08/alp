import { describe, expect, it } from "vitest";
import { describeHostStatus } from "./daemons";

describe("describeHostStatus", () => {
  it("shows a stopped built-in daemon as stopped instead of an error", () => {
    expect(describeHostStatus("error", true)).toEqual({
      label: "Stopped",
      tone: "muted",
      stopped: true,
    });
    expect(describeHostStatus("offline", true).label).toBe("Stopped");
  });

  it("keeps real connection errors for daemons that are not known to be stopped", () => {
    expect(describeHostStatus("error", false)).toEqual({
      label: "Error",
      tone: "error",
      stopped: false,
    });
  });

  it("lets a live connection win over a stale stopped status", () => {
    expect(describeHostStatus("online", true)).toEqual({
      label: "Online",
      tone: "success",
      stopped: false,
    });
  });
});
