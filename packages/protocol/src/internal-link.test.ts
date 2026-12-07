import { describe, expect, it } from "vitest";
import {
  buildInternalLink,
  buildInternalLinkRoute,
  isAlpInternalLinkTarget,
  parseInternalLink,
  type AlpInternalLinkTarget,
} from "./internal-link.js";

describe("internal Alp links", () => {
  it("round-trips agent, workspace, and static top-level targets", () => {
    const cases: Array<{ target: AlpInternalLinkTarget; link: string; route: string }> = [
      {
        target: { kind: "agent", serverId: "server/main", agentId: "agent 123" },
        link: "alp://h/server%2Fmain/agent/agent%20123",
        route: "/h/server%2Fmain/agent/agent%20123",
      },
      {
        target: { kind: "workspace", serverId: "srv-1", workspaceId: "ws-42" },
        link: "alp://h/srv-1/workspace/ws-42",
        route: "/h/srv-1/workspace/ws-42",
      },
      {
        target: { kind: "route", route: "/settings" },
        link: "alp://settings",
        route: "/settings",
      },
      {
        target: { kind: "route", route: "/settings/general" },
        link: "alp://settings/general",
        route: "/settings/general",
      },
      {
        target: { kind: "route", route: "/settings/notifications" },
        link: "alp://settings/notifications",
        route: "/settings/notifications",
      },
      {
        target: { kind: "route", route: "/sessions" },
        link: "alp://sessions",
        route: "/sessions",
      },
      {
        target: { kind: "route", route: "/schedules" },
        link: "alp://schedules",
        route: "/schedules",
      },
      {
        target: { kind: "route", route: "/open-project" },
        link: "alp://open-project",
        route: "/open-project",
      },
      {
        target: { kind: "route", route: "/new" },
        link: "alp://new",
        route: "/new",
      },
    ];

    for (const entry of cases) {
      expect(buildInternalLink(entry.target)).toBe(entry.link);
      expect(buildInternalLinkRoute(entry.target)).toBe(entry.route);
      expect(parseInternalLink(entry.link)).toEqual(entry.target);
      expect(isAlpInternalLinkTarget(entry.target)).toBe(true);
    }
  });

  it("normalizes uppercase scheme, host, trailing slashes, and settings section casing", () => {
    expect(parseInternalLink("ALP://SETTINGS/GENERAL/")).toEqual({
      kind: "route",
      route: "/settings/general",
    });
    expect(parseInternalLink("ALP://SESSIONS/")).toEqual({
      kind: "route",
      route: "/sessions",
    });
    expect(parseInternalLink("ALP://H/srv-1/agent/a-1")).toEqual({
      kind: "agent",
      serverId: "srv-1",
      agentId: "a-1",
    });
  });

  it("rejects Electron bundle origin, pairing links, query/hash mutations, and unknown routes", () => {
    const rejected = [
      "alp://app/",
      "alp://app/h/srv/agent/a1",
      "alp://app/settings",
      "alp://pair#offer=abc",
      "alp://pair#connect=abc",
      "alp://pair",
      "alp://h/srv/agent/a1?message=hello",
      "alp://h/srv/agent/a1#frag",
      "alp://h/srv/agent/a1/extra",
      "alp://h/srv/workspace/ws1?open=terminal:t1",
      "alp://h/srv/unknown/id",
      "alp://h/srv",
      "alp://settings/unknown-section",
      "alp://settings/general/extra",
      "alp://new?dir=/tmp",
      "alp://sessions/extra",
      "alp://unknown",
      "alp://user@settings",
      "alp://settings:8080",
      "https://h/srv/agent/a1",
      "alp://h/%E0%A4%A/agent/a1",
      "not-a-url",
    ];

    for (const candidate of rejected) {
      expect(parseInternalLink(candidate), `expected null for ${candidate}`).toBeNull();
    }
  });

  it("validates runtime target payloads with isAlpInternalLinkTarget", () => {
    expect(isAlpInternalLinkTarget(null)).toBe(false);
    expect(isAlpInternalLinkTarget({})).toBe(false);
    expect(isAlpInternalLinkTarget({ kind: "agent", serverId: "", agentId: "a" })).toBe(false);
    expect(isAlpInternalLinkTarget({ kind: "workspace", serverId: "s", workspaceId: " " })).toBe(
      false,
    );
    expect(isAlpInternalLinkTarget({ kind: "route", route: "/pair" })).toBe(false);
    expect(isAlpInternalLinkTarget({ kind: "route", route: "/settings/evil" })).toBe(false);
  });
});
