/**
 * COMPAT(paseo-plugins): Alp is a fork that loads plugins written for Paseo unchanged. Paseo
 * plugins read the host API as `context.paseo`, so every server context that carries `alp`
 * also carries it under `paseo`. Permanent while Alp accepts Paseo plugins.
 */
export function withPaseoAlias<Context extends { alp: unknown }>(
  context: Context,
): Context & { paseo: Context["alp"] } {
  return { ...context, paseo: context.alp };
}
