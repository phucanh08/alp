import { scrubText } from '@anhlp/alp-core/log';
import type { SessionSpec } from '../providers/resolve.ts';

type Servers = SessionSpec['mcpServers'];

/**
 * A spec as ALP may write it to disk (plans/reference/ALPD.md, Client MCP credentials, t-c212): the client's MCP
 * servers that carry credentials (see `credentialsOf`) are left out, because a server without its
 * credentials cannot be used. They live only in memory; the client sends them again when it
 * reopens the session. The spec is returned unchanged when it has nothing to leave out.
 */
export function withoutHostSecrets<T extends Pick<SessionSpec, 'mcpServers'>>(spec: T): T {
  const servers = spec?.mcpServers;
  if (!servers || typeof servers !== 'object') return spec;
  const kept = Object.entries(servers).filter(([, server]) => !credentialsOf(server).withheld);
  if (kept.length === Object.keys(servers).length) return spec;
  return { ...spec, mcpServers: Object.fromEntries(kept) };
}

/** The names of the client's MCP servers `withoutHostSecrets` leaves out of `spec`. */
export function withheldHostServers(spec: Pick<SessionSpec, 'mcpServers'> | undefined): string[] {
  const servers = spec?.mcpServers;
  if (!servers || typeof servers !== 'object') return [];
  return Object.entries(servers).filter(([, server]) => credentialsOf(server).withheld).map(([name]) => name);
}

/**
 * The credential values the client's MCP servers in `servers` carry, as they could be printed: a
 * timeline replaces each of them before it is written. Only values under a credential's name
 * (`Authorization`, `API_KEY`, `--token`) or shaped like one (`Bearer …`, `sk-…`), never an
 * ordinary setting such as `production`.
 */
export function hostSecretValues(servers: Servers): string[] {
  const values = new Set<string>();
  for (const server of Object.values(servers ?? {})) for (const value of credentialsOf(server).values) values.add(value);
  return [...values];
}

/** Headers that describe the request, not who makes it: never credentials. */
const PLAIN_HEADER = /^(accept(-[\w-]+)?|content-(type|length|encoding|language)|user-agent|cache-control|connection|mcp-protocol-version)$/i;
/** Names whose values are credentials (as the log's SECRET_NAME). */
const SECRET_NAME = /key|token|secret|passw(?:or)?d|credential|auth|cookie|private|session/i;
/** Shorter values are not replaced in text: they would match too much. */
const MIN_SECRET = 8;

/**
 * Whether a client's MCP server entry must be withheld from disk (it has env values, non-descriptive
 * headers, a URL with userinfo or a query, or a credential-looking argument), and the credential
 * values in it worth replacing in text: those of `SECRET_NAME` keys or shaped like a credential,
 * with each word of them (`Bearer <token>` also gives the token).
 */
function credentialsOf(server: unknown): { withheld: boolean; values: string[] } {
  const none = { withheld: false, values: [] };
  if (!server || typeof server !== 'object') return none;
  const { headers, env, url, args } = server as { headers?: unknown; env?: unknown; url?: unknown; args?: unknown };
  let withheld = false;
  const values: string[] = [];
  const add = (value: string) => {
    if (value.length >= MIN_SECRET) values.push(value);
    for (const word of value.split(/\s+/)) if (word.length >= MIN_SECRET && word !== value) values.push(word);
  };
  const named = (name: string, value: unknown) => {
    if (typeof value !== 'string' || !value) return;
    withheld = true;
    if (SECRET_NAME.test(name) || scrubbed(value)) add(value);
  };
  if (env && typeof env === 'object') for (const [name, value] of Object.entries(env)) named(name, value);
  if (headers && typeof headers === 'object') for (const [name, value] of Object.entries(headers)) if (!PLAIN_HEADER.test(name)) named(name, value);
  if (typeof url === 'string') {
    let parsed: URL | undefined;
    try { parsed = new URL(url); } catch {}
    if (parsed && (parsed.username || parsed.password || parsed.search)) {
      withheld = true;
      // Either part of the userinfo may be the credential (`https://<token>@host`, Basic with no password).
      if (parsed.username) add(decoded(parsed.username));
      if (parsed.password) add(decoded(parsed.password));
      for (const [name, value] of parsed.searchParams) if (SECRET_NAME.test(name) || scrubbed(value)) add(value);
    }
  }
  // An argument that looks like a credential (`TOKEN=…`, `--token=…`, `sk-…`), or the value after a flag that names one (`--api-key …`).
  if (Array.isArray(args)) {
    args.forEach((arg, index) => {
      if (typeof arg !== 'string' || !arg) return;
      const before = index > 0 && typeof args[index - 1] === 'string' ? args[index - 1] as string : undefined;
      const assigned = /^-{0,2}([\w.-]+)[=:](.+)$/.exec(arg);
      if (assigned && SECRET_NAME.test(assigned[1])) { withheld = true; add(assigned[2]); }
      else if (scrubbed(arg) || (before !== undefined && /^--?[\w-]+$/.test(before) && SECRET_NAME.test(before))) { withheld = true; add(arg); }
    });
  }
  return { withheld, values };
}

/** Whether the log's scrubbing changes `text`: it is shaped like a credential. */
const scrubbed = (text: string) => scrubText(text, { env: {}, max: Number.POSITIVE_INFINITY }) !== text;
const decoded = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };
