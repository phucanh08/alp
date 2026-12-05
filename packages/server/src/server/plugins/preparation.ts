import type pino from "pino";
import type { PluginManifest } from "./manifest.js";
import { runCompilerTask } from "./compiler.js";
import { pluginProcessEnvironment } from "./plugin-environment.js";

export async function runPluginBuild(
  directory: string,
  commands: PluginManifest["build"],
  logger: pino.Logger,
  alpHome: string | undefined,
): Promise<void> {
  if (!commands?.length) return;
  await runCompilerTask(
    { kind: "prepare", directory, commands, environment: pluginProcessEnvironment(alpHome) },
    (data, message) => logger.info(data, message),
  );
}
