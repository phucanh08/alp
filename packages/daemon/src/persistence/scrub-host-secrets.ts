import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { withheldHostServers, withoutHostSecrets } from '@anhlp/alp-runtime/index';
import { replaceFile } from '../lock.ts';

/**
 * One-off repair of a state directory written before t-c212: the client's MCP servers that carry
 * credentials (headers, env) are removed from every session record (`sessions/*.json`) and from
 * the running assignments (`live.json`), as alpd now writes them. Run it with alpd stopped: a
 * running alpd of an earlier version writes them again. Timelines are not rewritten (their
 * indexes point at byte offsets). Returns how many files it changed; it never reads them out.
 */
export async function scrubStoredHostSecrets(state: string): Promise<{ sessions: number; live: boolean }> {
  let sessions = 0;
  const directory = path.join(state, 'sessions');
  const names = await readdir(directory).catch((error: any) => { if (error?.code === 'ENOENT') return [] as string[]; throw error; });
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(directory, name);
    let record: any;
    try { record = JSON.parse(await readFile(file, 'utf8')); } catch { continue; }
    if (!record || typeof record !== 'object' || !record.spec || typeof record.spec !== 'object') continue;
    const spec = withoutHostSecrets(record.spec);
    if (spec === record.spec) continue;
    await rewrite(file, JSON.stringify({ ...record, spec, withheldMcp: withheldHostServers(record.spec) }));
    sessions++;
  }
  let live = false;
  const book = path.join(state, 'live.json');
  const entries: unknown = await readFile(book, 'utf8').then(text => JSON.parse(text)).catch(() => undefined);
  if (Array.isArray(entries)) {
    const scrubbed = entries.map((entry: any) => {
      if (!entry || typeof entry !== 'object' || !entry.spec || typeof entry.spec !== 'object') return entry;
      const spec = withoutHostSecrets(entry.spec);
      return spec === entry.spec ? entry : { ...entry, spec, withheldMcp: withheldHostServers(entry.spec) };
    });
    if (scrubbed.some((entry, index) => entry !== entries[index])) {
      await rewrite(book, JSON.stringify(scrubbed, null, 2) + '\n');
      live = true;
    }
  }
  return { sessions, live };
}

async function rewrite(file: string, body: string) {
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, body, { mode: 0o600 });
    await replaceFile(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
