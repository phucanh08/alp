import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const CANONICAL_SVG = readFileSync(
  path.resolve(import.meta.dirname, "../../../../../assets/brand/marks/alp-white.svg"),
  "utf8",
);
const CANONICAL_PATH = CANONICAL_SVG.match(/d="([^"]+)"/)?.[1] ?? "";
async function renderWebProbe(contents: string) {
  const { outputFiles } = await build({
    stdin: {
      contents,
      resolveDir: path.resolve(import.meta.dirname, "../../.."),
      loader: "jsx",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".json"],
    alias: { "react-native": "react-native-web", "@": path.resolve(import.meta.dirname, "../..") },
    jsx: "automatic",
    define: { __DEV__: "true", "process.env.NODE_ENV": '"development"' },
  });
  return spawnSync(process.execPath, ["-"], {
    input: outputFiles[0].text,
    encoding: "utf8",
  });
}

describe("AlpLogo", () => {
  it("renders the canonical Alp wordmark and tracks theme foreground color", async () => {
    const result = await renderWebProbe(`
      import React from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { StyleSheet, UnistylesRuntime } from "react-native-unistyles";
      import { AlpLogo } from "./src/components/icons/alp-logo";

      StyleSheet.configure({
        themes: {
          light: { colors: { foreground: "#111111" } },
          dark: { colors: { foreground: "#eeeeee" } },
        },
        settings: { initialTheme: "light" },
      });

      const explicit = renderToStaticMarkup(<AlpLogo size={24} color="#123456" />);
      const light = renderToStaticMarkup(<AlpLogo size={32} />);
      UnistylesRuntime.setTheme("dark");
      const dark = renderToStaticMarkup(<AlpLogo size={32} />);
      console.log(JSON.stringify({ explicit, light, dark }));
    `);

    expect(result.status, result.stderr).toBe(0);
    const rendered = JSON.parse(result.stdout) as {
      explicit: string;
      light: string;
      dark: string;
    };

    expect(CANONICAL_PATH.length).toBeGreaterThan(0);
    expect(rendered.explicit).toContain('width="24"');
    expect(rendered.explicit).toContain('height="24"');
    expect(rendered.explicit).toContain('viewBox="0 0 700 700"');
    expect(rendered.explicit).toContain(`d="${CANONICAL_PATH}"`);
    expect(rendered.explicit).toContain('fill="#123456"');

    expect(rendered.light).toContain('width="32"');
    expect(rendered.light).toContain('fill="#111111"');
    expect(rendered.dark).toContain('fill="#eeeeee"');
  });

  it("masks the web startup shimmer with the same wordmark", async () => {
    const result = await renderWebProbe(`
      import { alpLogoMaskImage } from "./src/components/icons/alp-logo";
      console.log(decodeURIComponent(alpLogoMaskImage(96)));
    `);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`d='${CANONICAL_PATH}'`);
  });
});
