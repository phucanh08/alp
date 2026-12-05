// These entries are supplied by the host and remain external in author bundles.
export const PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS = [
  "@alp/plugin/client",
  "@alp/plugin/client/ui",
  // COMPAT(pluginReactNativeEntrypoint): added in v0.13.0, remove after 2027-04-20
  "@alp/plugin/client/react-native",
] as const;

const PLUGIN_SERVER_ONLY_SDK_SPECIFIERS = [
  "@alp/plugin/server",
  "@alp/plugin/server/provider",
  "@alp/plugin/server/usage",
  "@alp/plugin/server/acp",
] as const;

export const PLUGIN_SDK_SPECIFIERS = [
  "@alp/plugin",
  ...PLUGIN_SERVER_ONLY_SDK_SPECIFIERS,
  ...PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS,
] as const;

// COMPAT(paseo-plugins): Alp is a fork that loads plugins written for Paseo unchanged.
// Paseo plugins import the SDK as @getpaseo/plugin; the host serves Alp's runtime for it.
// Permanent while Alp accepts Paseo plugins.
const PASEO_PLUGIN_SDK_PREFIX = "@getpaseo/plugin";
const ALP_PLUGIN_SDK_PREFIX = "@alp/plugin";

/** Maps a Paseo SDK specifier to the Alp entry that serves it. Other specifiers pass through. */
export function canonicalPluginSdkSpecifier(specifier: string): string {
  if (specifier === PASEO_PLUGIN_SDK_PREFIX || specifier.startsWith(`${PASEO_PLUGIN_SDK_PREFIX}/`))
    return ALP_PLUGIN_SDK_PREFIX + specifier.slice(PASEO_PLUGIN_SDK_PREFIX.length);
  return specifier;
}

// COMPAT(paseo-plugins): every SDK entry under both scopes stays external in author bundles.
export const PLUGIN_HOST_SDK_SPECIFIERS = [
  ...PLUGIN_SDK_SPECIFIERS,
  ...PLUGIN_SDK_SPECIFIERS.map(
    (specifier) => PASEO_PLUGIN_SDK_PREFIX + specifier.slice(ALP_PLUGIN_SDK_PREFIX.length),
  ),
];

export function isPluginSdkSpecifier(name: string): boolean {
  return (PLUGIN_SDK_SPECIFIERS as readonly string[]).includes(canonicalPluginSdkSpecifier(name));
}

export function isPluginClientOnlySdkSpecifier(name: string): boolean {
  return (PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS as readonly string[]).includes(
    canonicalPluginSdkSpecifier(name),
  );
}

export function isPluginServerOnlySdkSpecifier(name: string): boolean {
  return (PLUGIN_SERVER_ONLY_SDK_SPECIFIERS as readonly string[]).includes(
    canonicalPluginSdkSpecifier(name),
  );
}
