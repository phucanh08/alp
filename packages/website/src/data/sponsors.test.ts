import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SPONSORS, SPONSOR_CONTACT_HREF, sponsorHref } from "./sponsors";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const WEBSITE_PUBLIC = fileURLToPath(new URL("../../public", import.meta.url));
const READMES = ["README.md", "README.zh-CN.md", "README.ja.md", "README.ko.md"];

const ACME = {
  name: "Acme",
  url: "https://acme.dev",
  logo: { onDark: "", onLight: "" },
  description: "",
};

describe("sponsorHref", () => {
  it("tags a website link with the surface it is shown on", () => {
    expect(sponsorHref(ACME, "website", "docs-footer")).toBe(
      "https://acme.dev/?utm_source=alp&utm_medium=website&utm_campaign=sponsor&utm_content=docs-footer",
    );
  });

  it("tags a link outside the website with its channel only", () => {
    expect(sponsorHref(ACME, "x")).toBe(
      "https://acme.dev/?utm_source=alp&utm_medium=x&utm_campaign=sponsor",
    );
  });
});

describe("SPONSORS", () => {
  it.each(SPONSORS)("ships both logo inks for $name", (sponsor) => {
    expect(existsSync(`${WEBSITE_PUBLIC}${sponsor.logo.onDark}`)).toBe(true);
    expect(existsSync(`${WEBSITE_PUBLIC}${sponsor.logo.onLight}`)).toBe(true);
  });

  // These companies sponsor Paseo, not this fork. An upstream sync must not bring them back.
  it.each(READMES)("stay out of the fork's %s", (readme) => {
    const text = readFileSync(`${REPO_ROOT}${readme}`, "utf8");

    expect(text).not.toContain("<!-- Sponsors:");
    expect(SPONSORS.filter((sponsor) => text.includes(sponsorHref(sponsor, "readme")))).toEqual([]);
  });
});

describe("SPONSOR_CONTACT_HREF", () => {
  it("opens an email to Mo about sponsorship", () => {
    expect(SPONSOR_CONTACT_HREF).toBe("mailto:mo@paseo.sh?subject=Alp%20sponsorship");
  });
});
