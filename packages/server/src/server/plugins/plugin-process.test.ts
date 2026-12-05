import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("keeps React out of the plugin host's runtime dependency graph", async () => {
  await expect(
    build({
      entryPoints: [
        fileURLToPath(new URL("./plugin-process.ts", import.meta.url)),
        "@alp/plugin",
        "@alp/plugin/server",
        "@alp/plugin/server/provider",
        "@alp/plugin/server/acp",
      ],
      outdir: "unused",
      conditions: ["source"],
      bundle: true,
      platform: "node",
      format: "esm",
      // Node evaluates re-exports even when the host only imports one helper.
      treeShaking: false,
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "no-react",
          setup(context) {
            context.onResolve(
              { filter: /^(react|react-dom|react-native|use-sync-external-store)(\/|$)/ },
              ({ path, importer }) => ({
                errors: [{ text: `React dependency ${path} imported by ${importer}` }],
              }),
            );
          },
        },
      ],
    }),
  ).resolves.toMatchObject({ errors: [] });
});

it("exposes CLI probes through the plugin host's server SDK", async () => {
  const { evaluateBundle } = await import("./bundle-evaluator.js");
  const setup = evaluateBundle(`(require) => ({ default: async () => {
    const { execCommand } = require("@alp/plugin/server");
    const { stdout } = await execCommand(${JSON.stringify(process.execPath)}, ["-e", "process.stdout.write('plugin CLI ready')"]);
    if (stdout !== "plugin CLI ready") throw new Error("CLI output was lost");
  } })`);
  // This contribution uses no server context APIs; it exercises the host's real SDK binding.
  await expect(setup(undefined as never)).resolves.toBeUndefined();
});

it("serves the Alp server SDK to a Paseo plugin's @getpaseo/plugin requires", async () => {
  const { evaluateBundle } = await import("./bundle-evaluator.js");
  const [alpShared, alpServer, alpProvider] = await Promise.all([
    import("@alp/plugin"),
    import("@alp/plugin/server"),
    import("@alp/plugin/server/provider"),
  ]);
  const setup = evaluateBundle(`(require) => ({ default: () => [
    require("@getpaseo/plugin"),
    require("@getpaseo/plugin/server"),
    require("@getpaseo/plugin/server/provider"),
  ] })`);
  const [shared, server, provider] = setup(undefined as never) as unknown as unknown[];
  expect(shared).toBe(alpShared);
  expect(server).toBe(alpServer);
  expect(provider).toBe(alpProvider);
});

it("keeps a Paseo plugin's client SDK out of server code", async () => {
  const { evaluateBundle } = await import("./bundle-evaluator.js");
  const setup = evaluateBundle(
    `(require) => ({ default: () => require("@getpaseo/plugin/client") })`,
  );
  expect(() => setup(undefined as never)).toThrow(
    "@alp/plugin/client is available only in plugin client code",
  );
});

it("gives plugin processes the daemon's home as PASEO_HOME over an inherited one", async () => {
  const { pluginProcessEnvironment } = await import("./plugin-environment.js");
  const parent = { PASEO_HOME: "/home/user/.paseo", PATH: "/usr/bin" };

  expect(pluginProcessEnvironment("/home/user/.alp", parent)).toEqual({
    PASEO_HOME: "/home/user/.alp",
    PATH: "/usr/bin",
  });
  expect(pluginProcessEnvironment(undefined, parent)).toEqual({ PATH: "/usr/bin" });
  expect(parent.PASEO_HOME).toBe("/home/user/.paseo");
});
