import { describe, expect, it } from "vitest";

import { buildBugReportUrl } from "./bug-report";

describe("buildBugReportUrl", () => {
  it("names the running Beta in the bug report form", () => {
    expect(buildBugReportUrl("0.23.0-beta.1")).toBe(
      "https://github.com/phucanh08/alp/issues/new?template=bug-report.yml&alp-version=0.23.0-beta.1",
    );
  });

  it("opens the bug report form without a version when it is unknown", () => {
    expect(buildBugReportUrl(null)).toBe(
      "https://github.com/phucanh08/alp/issues/new?template=bug-report.yml",
    );
  });
});
