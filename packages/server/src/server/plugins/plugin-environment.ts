/**
 * COMPAT(paseo-plugins): Alp is a fork that loads plugins written for Paseo unchanged. Paseo
 * plugins keep their data under `PASEO_HOME`. Every plugin process and plugin build command gets
 * `PASEO_HOME` set to this daemon's home, replacing any value the daemon inherited (for example
 * when a Paseo agent started it), so plugin data stays in Alp's home. Agents and terminals keep
 * their own environment. Permanent while Alp accepts Paseo plugins.
 */
export function pluginProcessEnvironment(
  alpHome: string | undefined,
  parent: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment = { ...parent };
  if (alpHome === undefined) delete environment.PASEO_HOME;
  else environment.PASEO_HOME = alpHome;
  return environment;
}
