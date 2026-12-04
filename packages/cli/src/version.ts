import { createRequire } from "node:module";

declare const __ALP_CLI_VERSION__: string | undefined;

interface CliPackageJson {
  version?: unknown;
}

export function resolveCliVersion(): string {
  if (typeof __ALP_CLI_VERSION__ === "string" && __ALP_CLI_VERSION__.length > 0) {
    return __ALP_CLI_VERSION__;
  }
  const require = createRequire(import.meta.url);
  const packageJson = require("../package.json") as CliPackageJson;
  if (typeof packageJson.version === "string" && packageJson.version.trim().length > 0) {
    return packageJson.version.trim();
  }
  throw new Error("Unable to resolve @alp/cli version from package.json.");
}
