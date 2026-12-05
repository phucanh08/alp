/**
 * COMPAT(paseo-plugins): Alp is a fork that loads plugins written for Paseo unchanged. Those
 * plugins import the SDK as `@getpaseo/plugin*` and read the host API under Paseo names. These
 * helpers serve Alp's runtime under both names. Permanent while Alp accepts Paseo plugins.
 */
const PASEO_PLUGIN_SDK_PREFIX = "@getpaseo/plugin";
const ALP_PLUGIN_SDK_PREFIX = "@alp/plugin";

/** Maps a Paseo SDK specifier to the Alp entry that serves it. Other specifiers pass through. */
export function canonicalPluginSdkSpecifier(specifier: string): string {
  if (specifier === PASEO_PLUGIN_SDK_PREFIX || specifier.startsWith(`${PASEO_PLUGIN_SDK_PREFIX}/`))
    return ALP_PLUGIN_SDK_PREFIX + specifier.slice(PASEO_PLUGIN_SDK_PREFIX.length);
  return specifier;
}

/** Adds `paseo` beside `alp` for plugins that read the host API by its Paseo name. */
export function withPaseoAlias<Context extends { alp: unknown }>(
  context: Context,
): Context & { paseo: Context["alp"] } {
  return { ...context, paseo: context.alp };
}
