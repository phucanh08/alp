import type { SessionSpec } from '../providers/resolve.ts';

/**
 * A spec as ALP may write it to disk (plans/reference/ALPD.md §31): the client's MCP servers
 * that carry credentials (an http/sse server with headers, a stdio server with env) are left
 * out, because a server without its credentials cannot be used. They live only in memory; the
 * client sends them again when it reopens the session (t-c212). The spec is returned unchanged
 * when it has nothing to leave out.
 */
export function withoutHostSecrets<T extends Pick<SessionSpec, 'mcpServers'>>(spec: T): T {
  const servers = spec?.mcpServers;
  if (!servers || typeof servers !== 'object') return spec;
  const kept = Object.entries(servers).filter(([, server]) => !carriesSecrets(server));
  if (kept.length === Object.keys(servers).length) return spec;
  return { ...spec, mcpServers: Object.fromEntries(kept) };
}

/** Whether a client's MCP server entry carries headers or environment values. */
function carriesSecrets(server: unknown) {
  if (!server || typeof server !== 'object') return false;
  const { headers, env } = server as { headers?: unknown; env?: unknown };
  const some = (value: unknown) => !!value && typeof value === 'object' && Object.keys(value).length > 0;
  return some(headers) || some(env);
}
