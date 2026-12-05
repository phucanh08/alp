import { createRequire } from "node:module";
import * as pluginSharedRuntime from "@alp/plugin";
import * as pluginProviderRuntime from "@alp/plugin/server/provider";
import * as pluginAcpRuntime from "@alp/plugin/server/acp";
import * as pluginUsageRuntime from "@alp/plugin/server/usage";
import * as pluginServerRuntime from "@alp/plugin/server";
import type { PluginServerContribution } from "@alp/plugin/server";
import * as zod from "zod";
import {
  canonicalPluginSdkSpecifier,
  isPluginClientOnlySdkSpecifier,
} from "./plugin-sdk-specifiers.js";

const nodeRequire = createRequire(import.meta.url);

function runtimeRequire(specifier: string): unknown {
  // COMPAT(paseo-plugins): Paseo plugins require @getpaseo/plugin*; serve the Alp runtime.
  const name = canonicalPluginSdkSpecifier(specifier);
  if (isPluginClientOnlySdkSpecifier(name)) {
    throw new Error(`${name} is available only in plugin client code`);
  }
  if (name === "@alp/plugin") return pluginSharedRuntime;
  if (name === "@alp/plugin/server") return pluginServerRuntime;
  if (name === "@alp/plugin/server/provider") return pluginProviderRuntime;
  if (name === "@alp/plugin/server/acp") return pluginAcpRuntime;
  if (name === "@alp/plugin/server/usage") return pluginUsageRuntime;
  if (name === "zod") return zod;
  if (name === "@alp/plugin/client/host") throw new Error(`${name} is private to the app host`);
  return nodeRequire(specifier);
}

export function evaluateBundle(bundle: string): PluginServerContribution {
  const evaluate: (source: string) => unknown = globalThis.eval;
  const factory = evaluate(bundle);
  if (typeof factory !== "function") throw new Error("Plugin server bundle is not executable");
  const exports = factory(runtimeRequire);
  const setup =
    exports !== null && typeof exports === "object" ? Reflect.get(exports, "default") : undefined;
  if (typeof setup !== "function") {
    throw new Error("Plugin server bundle must default export a function");
  }
  return setup as PluginServerContribution;
}
