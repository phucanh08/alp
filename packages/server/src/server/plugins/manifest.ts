import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PluginIdSchema, PluginRequirementsSchema } from "@alp/protocol/messages";
import { validatePluginRequirements } from "@alp/protocol/plugin-requirements";

const MANIFEST_FILENAME = "alp-plugin.json";
// COMPAT(paseo-plugins): Alp is a fork that loads plugins written for Paseo unchanged, so a
// package without alp-plugin.json falls back to Paseo's manifest. Permanent while Alp accepts
// Paseo plugins.
const PASEO_MANIFEST_FILENAME = "paseo-plugin.json";
const PluginBuildCommandSchema = z
  .array(z.string().refine((argument) => argument.trim().length > 0))
  .min(1);
// Manifest asset paths use forward slashes and stay inside the plugin package.
const PluginAssetPathSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      value === value.trim() &&
      !value.startsWith("/") &&
      !/[\\:?#\p{Cc}]/u.test(value) &&
      !value.split("/").includes("..") &&
      !value.endsWith("/") &&
      value.split("/").at(-1) !== ".",
    "Expected a relative file path inside the plugin package",
  );
const PluginManifestSchema = z.object({
  id: PluginIdSchema,
  name: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  icon: PluginAssetPathSchema.refine(
    (value) => /\.png$/i.test(value),
    "Expected a relative path to a PNG",
  ).optional(),
  media: z.array(z.union([PluginAssetPathSchema, z.url({ protocol: /^https$/ })])).optional(),
  requirements: PluginRequirementsSchema.strip().optional(),
  build: z.array(PluginBuildCommandSchema).min(1).optional(),
});

const KNOWN_REQUIREMENT_KEYS = new Set(Object.keys(PluginRequirementsSchema.shape));

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

async function isFile(filePath: string): Promise<boolean> {
  const info = await stat(filePath).catch(() => null);
  return info?.isFile() ?? false;
}

/** alp-plugin.json wins when a package ships both manifests. */
async function findManifestPath(directory: string): Promise<string> {
  const manifestPath = path.join(directory, MANIFEST_FILENAME);
  if (await isFile(manifestPath)) return manifestPath;
  const paseoManifestPath = path.join(directory, PASEO_MANIFEST_FILENAME);
  if (await isFile(paseoManifestPath)) return paseoManifestPath;
  throw new Error(`Plugin manifest is missing: ${manifestPath}`);
}

export async function readPluginManifest(directory: string): Promise<PluginManifest> {
  const manifestPath = await findManifestPath(directory);
  const raw: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const rawRequirements =
    typeof raw === "object" && raw !== null ? Reflect.get(raw, "requirements") : undefined;
  if (
    typeof rawRequirements === "object" &&
    rawRequirements !== null &&
    !Array.isArray(rawRequirements)
  ) {
    const unknown = Object.keys(rawRequirements).filter((key) => !KNOWN_REQUIREMENT_KEYS.has(key));
    if (unknown.length > 0) {
      console.warn(
        `[Plugins] Manifest ${manifestPath} ignored unknown requirements keys: ${unknown.join(", ")}`,
      );
    }
  }
  const manifest = PluginManifestSchema.parse(raw);
  validatePluginRequirements(manifest.requirements);
  return manifest;
}
