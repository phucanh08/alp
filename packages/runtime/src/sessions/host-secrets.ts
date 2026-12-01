import { scrubText } from '@anhlp/alp-core/log';
import type { SessionSpec } from '../providers/resolve.ts';

type Servers = SessionSpec['mcpServers'];

/**
 * A spec as ALP may write it to disk (plans/reference/ALPD.md, Client MCP credentials, t-c212): the client's MCP
 * servers that carry credentials (see `secretsOf`) are left out, because a server without its
 * credentials cannot be used. They live only in memory; the client sends them again when it
 * reopens the session. The spec is returned unchanged when it has nothing to leave out.
 */
export function withoutHostSecrets<T extends Pick<SessionSpec, 'mcpServers'>>(spec: T): T {
  const servers = spec?.mcpServers;
  if (!servers || typeof servers !== 'object') return spec;
  const kept = Object.entries(servers).filter(([, server]) => !secretsOf(server).length);
  if (kept.length === Object.keys(servers).length) return spec;
  return { ...spec, mcpServers: Object.fromEntries(kept) };
}

/** The names of the client's MCP servers `withoutHostSecrets` leaves out of `spec`. */
export function withheldHostServers(spec: Pick<SessionSpec, 'mcpServers'> | undefined): string[] {
  const servers = spec?.mcpServers;
  if (!servers || typeof servers !== 'object') return [];
  return Object.entries(servers).filter(([, server]) => secretsOf(server).length).map(([name]) => name);
}

/**
 * The credential values the client's MCP servers in `servers` carry, as they could be printed:
 * a timeline replaces each of them before it is written.
 */
export function hostSecretValues(servers: Servers): string[] {
  const values = new Set<string>();
  for (const server of Object.values(servers ?? {})) for (const value of secretsOf(server)) if (value.length >= MIN_SECRET) values.add(value);
  return [...values];
}

const PLAIN_HEADER = /^(accept(-[\w-]+)?|content-(type|length|encoding|language)|user-agent|cache-control|connection|mcp-protocol-version)$/i;

/** Shorter values are not replaced in text: they would match too much. */
const MIN_SECRET = 8;

/**
 * The credential values a client's MCP server entry carries: its header and env values (and each
 * word of them, so `Bearer <token>` also gives the token), a URL with userinfo or a query and the
 * parts of it, and every argument the log's scrubbing would change. Empty when it carries none.
 */
function secretsOf(server: unknown): string[] {
  if (!server || typeof server !== 'object') return [];
  const { headers, env, url, args } = server as { headers?: unknown; env?: unknown; url?: unknown; args?: unknown };
  const found: string[] = [];
  const add = (value: unknown) => {
    if (typeof value !== 'string' || !value) return;
    found.push(value);
    for (const word of value.split(/\s+/)) if (word.length >= MIN_SECRET && word !== value) found.push(word);
  };
  if (env && typeof env === 'object') for (const value of Object.values(env)) add(value);
  // Headers that describe the request, not who makes it, are not credentials (and would match too much text).
  if (headers && typeof headers === 'object') for (const [name, value] of Object.entries(headers)) if (!PLAIN_HEADER.test(name)) add(value);
  if (typeof url === 'string') {
    let parsed: URL | undefined;
    try { parsed = new URL(url); } catch {}
    if (parsed && (parsed.username || parsed.password || parsed.search)) {
      add(url);
      for (const part of [decoded(parsed.username), decoded(parsed.password), ...parsed.searchParams.values()]) if (part.length >= MIN_SECRET) found.push(part);
    }
  }
  // An argument that looks like a credential (`TOKEN=…`, `sk-…`), or the value after a flag that names one (`--api-key …`).
  if (Array.isArray(args)) {
    args.forEach((arg, index) => {
      if (typeof arg !== 'string') return;
      const before = index > 0 && typeof args[index - 1] === 'string' ? args[index - 1] as string : undefined;
      if (scrubbed(arg) || (before !== undefined && !scrubbed(before) && scrubbed(`${before} ${arg}`))) add(arg);
    });
  }
  return found;
}

/** Whether the log's scrubbing changes `text`: it looks like, or names, a credential. */
const scrubbed = (text: string) => scrubText(text, { env: {}, max: Number.POSITIVE_INFINITY }) !== text;
const decoded = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };
