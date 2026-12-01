import { lstat, open, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { hostSecretValues, withheldHostServers, withoutHostSecrets } from '@anhlp/alp-runtime/index';
import { REDACTED } from '@anhlp/alp-core/log';
import { readLock } from '@anhlp/alp-client/index';
import { replaceFile } from '../lock.ts';
import { withoutLiterals } from './store.ts';

/**
 * One file the repair changes (or would change): where, what, and how many values; never the values.
 * `fields`: the top-level fields of a record (one level deeper under `spec`) the repair changes, so
 * an unexpected one (a `cwd`, a `title` that happens to hold a value) shows before `--apply`.
 */
export type ScrubChange = { file: string; replaced: number; servers?: string[]; entries?: number; lines?: number; fields?: string[] };
/**
 * A file that holds one of the values after the repair, and how many times; never the value.
 * `inner`: for an ALP backup, the files in it that hold one (`state/sessions/ses_1.json`; a
 * project's as `project:0:.alp/...`).
 */
export type ScrubRemaining = { file: string; occurrences: number; inner?: string[] };
export type ScrubReport = {
  apply: boolean;
  /** How many distinct credential values were looked for. */
  values: number;
  sessions: ScrubChange[];
  live?: ScrubChange;
  timelines: ScrubChange[];
  /** The timeline indexes removed (or that would be): alpd rebuilds them from the timeline. */
  indexes: string[];
  /**
   * Files anywhere in the home that hold one of the values after the repair (an ALP backup's
   * files decoded from their base64 chunks, other gzip content gunzipped): it does not change them.
   */
  remaining: ScrubRemaining[];
  /** Directories of the home not searched for remaining values (project checkouts, dependencies). */
  notSearched: string[];
  /** Files and directories it could not read (as JSON, or to search: too large, unreadable) and left as they were. */
  unreadable: string[];
};

/** Shorter values are not replaced in text: they would match too much (as host-secrets' MIN_SECRET). */
const MIN_VALUE = 8;
/** Larger files are not read whole (a string's limit is near 512 MiB): a timeline is refused before anything is written, another file named as unreadable. */
const MAX_READ = 256 * 1024 * 1024;
/** The lock's `maintenance` while `alp daemon scrub-secrets` runs. */
export const SCRUB_MAINTENANCE = 'daemon scrub-secrets';

/**
 * One-off repair of an ALP home written before t-c212 (t-230b), run with alpd stopped by
 * `alp daemon scrub-secrets`. The client's MCP servers that carry credentials are taken out of every
 * session record (`state/sessions/*.json`) and running assignment (`state/live.json`) and named in
 * `withheldMcp`, as alpd writes them since t-c212: nothing else of a record changes, no record is
 * removed, and the client's reopening gives the servers back. Their credential values (the
 * `hostSecretValues` rules), and those in `extraValues`, are then replaced by `[redacted]` in every
 * string of those records and of every timeline line (`state/timeline/*.jsonl`); a timeline it
 * rewrites loses its index (`.idx`, `.history.json`), which alpd rebuilds from the timeline on the
 * next read. Writes are atomic (a synced temporary file renamed over the old one). Without `apply`
 * it only reports what it would change. A value it never saw in a record is not replaced: a
 * timeline whose record alpd already rewrote keeps it, unless `extraValues` names it. The
 * timelines are written first, the records they take the values from last: a run cut short
 * finds the same values again when it is run again.
 */
export async function scrubStoredHostSecrets(given: string, { apply = false, extraValues = [] }: { apply?: boolean; extraValues?: readonly string[] } = {}): Promise<ScrubReport> {
  // A home given as a link is searched where it leads (the search does not follow links below it).
  const home = await realpath(given).catch(() => path.resolve(given));
  const state = path.join(home, 'state');
  const relative = (file: string) => path.relative(home, file) || '.';
  const report: ScrubReport = { apply, values: 0, sessions: [], timelines: [], indexes: [], remaining: [], notSearched: [], unreadable: [] };
  const handled = new Set<string>();
  let values: string[] = [];
  const remain = (file: string, text: string | Buffer) => {
    const occurrences = count(text, values);
    if (occurrences) report.remaining.push({ file, occurrences });
  };
  const unreadable = (file: string) => report.unreadable.push(relative(file));

  // Session records and live.json: read once, for their values and their new contents.
  const sessionsDir = path.join(state, 'sessions');
  const records: Array<{ file: string; record: any }> = [];
  for (const name of (await list(sessionsDir)).sort()) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(sessionsDir, name);
    if (!await regular(file)) continue;
    try { records.push({ file, record: JSON.parse(await readFile(file, 'utf8')) }); } catch { report.unreadable.push(relative(file)); }
  }
  const liveFile = path.join(state, 'live.json');
  let entries: unknown;
  const liveText = await readFile(liveFile, 'utf8').catch((error: any) => { if (error?.code === 'ENOENT') return undefined; throw error; });
  if (liveText !== undefined) { try { entries = JSON.parse(liveText); } catch { report.unreadable.push(relative(liveFile)); } }

  const found = new Set<string>();
  const specOf = (holder: any) => holder && typeof holder === 'object' && holder.spec && typeof holder.spec === 'object' ? holder.spec : undefined;
  for (const { record } of records) for (const value of hostSecretValues(specOf(record)?.mcpServers)) found.add(value);
  if (Array.isArray(entries)) for (const entry of entries) for (const value of hostSecretValues(specOf(entry)?.mcpServers)) found.add(value);
  for (const value of extraValues) if (value.length >= MIN_VALUE) found.add(value);
  values = [...found].sort((a, b) => b.length - a.length);
  report.values = values.length;

  /** `holder` without its credentialed servers (named in withheldMcp) and with every value replaced. */
  const scrubbed = (holder: any, servers: string[], fields: Set<string>) => {
    let next = holder;
    const spec = specOf(holder);
    if (spec) {
      const kept = withoutHostSecrets(spec);
      if (kept !== spec) {
        const names = withheldHostServers(spec);
        servers.push(...names);
        next = { ...holder, spec: kept, withheldMcp: [...new Set([...(Array.isArray(holder.withheldMcp) ? holder.withheldMcp : []), ...names])] };
      }
    }
    const count = { replaced: 0 };
    next = values.length ? withoutLiterals(next, values, count) : next;
    if (next !== holder) for (const field of changedFields(holder, next)) fields.add(field);
    return { next, replaced: count.replaced };
  };

  /** The records and live.json as they are to be written, after the timelines. */
  const later: Array<[string, string]> = [];
  for (const { file, record } of records) {
    const servers: string[] = [];
    const fields = new Set<string>();
    const { next, replaced } = scrubbed(record, servers, fields);
    if (next === record) continue;
    const body = JSON.stringify(next);
    report.sessions.push({ file: relative(file), servers, replaced, fields: [...fields].sort() });
    handled.add(file);
    remain(relative(file), body);
    later.push([file, body]);
  }

  if (Array.isArray(entries)) {
    const servers: string[] = [];
    const fields = new Set<string>();
    let replaced = 0, changed = 0;
    const next = entries.map(entry => {
      const result = scrubbed(entry, servers, fields);
      replaced += result.replaced;
      if (result.next !== entry) changed++;
      return result.next;
    });
    if (changed) {
      const body = JSON.stringify(next, null, 2) + '\n';
      report.live = { file: relative(liveFile), servers: [...new Set(servers)], entries: changed, replaced, fields: [...fields].sort() };
      handled.add(liveFile);
      remain(relative(liveFile), body);
      later.push([liveFile, body]);
    }
  }

  // Timelines, the roots' and their branches': only lines that hold a value are written again.
  const timelineDir = path.join(state, 'timeline');
  const timelines: string[] = [];
  for (const name of values.length ? (await list(timelineDir)).sort() : []) {
    const file = path.join(timelineDir, name);
    if (!name.endsWith('.jsonl')) continue;
    const info = await regular(file);
    if (!info) continue;
    if (info.size > MAX_READ) throw new Error(`${relative(file)} is ${Math.round(info.size / 1024 / 1024)} MiB, more than this repair reads (${MAX_READ / 1024 / 1024} MiB); nothing was changed`);
    timelines.push(file);
  }
  for (const file of timelines) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    let replaced = 0, changed = 0;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line || !holds(line, values)) continue;
      let next: string;
      try {
        const count = { replaced: 0 };
        next = JSON.stringify(withoutLiterals(JSON.parse(line), values, count));
        replaced += count.replaced;
      } catch {
        // A line a crash cut short is not JSON: its text is replaced as it is.
        next = line;
        for (const value of values) for (const form of new Set([value, escaped(value)])) {
          const parts = next.split(form);
          replaced += parts.length - 1;
          next = parts.join(REDACTED);
        }
      }
      if (next !== line) { lines[index] = next; changed++; }
    }
    if (!changed) continue;
    const body = lines.join('\n');
    report.timelines.push({ file: relative(file), lines: changed, replaced });
    handled.add(file);
    remain(relative(file), body);
    const indexes = [`${file}.idx`, `${file}.history.json`];
    for (const index of indexes) {
      if (await lstat(index).then(() => true, () => false)) { report.indexes.push(relative(index)); handled.add(index); }
    }
    if (apply) {
      // The timeline first: an index left behind no longer matches its inode, and alpd rebuilds it anyway.
      await rewrite(file, body);
      for (const index of indexes) await rm(index, { force: true });
    }
  }
  if (apply) for (const [file, body] of later) await rewrite(file, body);

  // What still holds a value: the files above as they are (or would be) written, and every other
  // file of the home, the run logs, boards, copies and backups (an ALP backup's files are decoded).
  // Nothing here throws: the files above are already written, and the report is printed whatever it meets.
  if (values.length) {
    const { files, skipped, failed } = await walk(home, home);
    report.notSearched.push(...skipped.map(relative));
    for (const directory of failed) unreadable(directory);
    for (const file of files) {
      if (handled.has(file)) continue;
      try {
        const info = await regular(file);
        if (!info) continue;
        let bytes: Buffer | undefined = info.size > MAX_READ ? undefined : await readFile(file).catch(() => undefined);
        if (bytes && bytes[0] === 0x1f && bytes[1] === 0x8b) {
          bytes = await gunzipAsync(bytes, { maxOutputLength: MAX_READ }).catch(() => undefined);
          if (bytes === undefined) { unreadable(file); continue; }
          const found = searchGzip(bytes, values);
          if (found.occurrences) report.remaining.push({ file: relative(file), ...found });
          continue;
        }
        if (bytes === undefined) unreadable(file);
        else remain(relative(file), bytes);
      } catch { unreadable(file); }
    }
  }
  report.remaining.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  return report;
}

/**
 * The entry `alp daemon scrub-secrets` runs in alpd's script (`--scrub-host-secrets`), with alpd's
 * lock already taken for the repair. Prints what it changed or would change; never a value.
 */
export async function scrubCommand(home: string, args: string[]) {
  // Only under the lock alp daemon scrub-secrets takes: `alp daemon run --scrub-host-secrets` would skip its checks.
  const lock = await readLock(home);
  if (lock?.pid !== process.pid || lock.maintenance !== SCRUB_MAINTENANCE) throw new Error('this repair runs only through alp daemon scrub-secrets, which refuses while alpd runs and holds alpd\'s lock for it');
  const { values } = parseArgs({ args, options: { 'scrub-host-secrets': { type: 'boolean' }, apply: { type: 'boolean' }, json: { type: 'boolean' }, 'values-file': { type: 'string' } } });
  const extra = values['values-file'] === undefined ? [] : (await readFile(path.resolve(values['values-file']), 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const short = extra.filter(value => value.length < MIN_VALUE).length;
  if (short) throw new Error(`${short} value${short === 1 ? '' : 's'} in --values-file ${short === 1 ? 'is' : 'are'} shorter than ${MIN_VALUE} characters: they would replace ordinary text; remove ${short === 1 ? 'it' : 'them'}`);
  const report = await scrubStoredHostSecrets(home, { apply: values.apply === true, extraValues: extra });
  if (values.json) { console.log(JSON.stringify(report)); return report; }
  const s = (count: number) => count === 1 ? '' : 's';
  console.log(`${report.apply ? 'scrubbed' : 'dry run: nothing was changed; pass --apply to write'} (${home})`);
  console.log(`  ${report.values} credential value${s(report.values)} looked for (from the client MCP servers in session records and live.json${extra.length ? ', and --values-file' : ''})`);
  const verb = report.apply ? '' : 'would ';
  const replaced = report.apply ? 'replaced' : 'to replace';
  const fields = (change: ScrubChange) => change.fields?.length ? `; fields ${report.apply ? 'changed' : 'to change'}: ${change.fields.join(', ')}` : '';
  for (const change of report.sessions) console.log(`  ${change.file}: ${change.servers!.length ? `${verb}withhold ${change.servers!.join(', ')}; ` : ''}${change.replaced} value${s(change.replaced)} ${replaced}${fields(change)}`);
  if (report.live) console.log(`  ${report.live.file}: ${report.live.entries} entr${report.live.entries === 1 ? 'y' : 'ies'}; ${report.live.servers!.length ? `${verb}withhold ${report.live.servers!.join(', ')}; ` : ''}${report.live.replaced} value${s(report.live.replaced)} ${replaced}${fields(report.live)}`);
  for (const change of report.timelines) console.log(`  ${change.file}: ${change.lines} line${s(change.lines!)}, ${change.replaced} value${s(change.replaced)} ${replaced}`);
  if (report.indexes.length) console.log(`  ${verb}remove ${report.indexes.length} timeline index file${s(report.indexes.length)} (alpd rebuilds them): ${report.indexes.join(', ')}`);
  if (!report.sessions.length && !report.live && !report.timelines.length) console.log('  nothing to change');
  const searched = "searched: the whole home, the files inside backups too";
  if (report.remaining.length) {
    console.log(`  still holding a value${report.apply ? '' : ' after --apply'} (this command does not change them; ${searched}):`);
    for (const { file, occurrences, inner } of report.remaining) console.log(`    ${file}: ${occurrences} occurrence${s(occurrences)}${inner?.length ? ` (in ${inner.join(', ')})` : ''}`);
  } else if (report.values) console.log(`  no other file of the home holds a value${report.apply ? '' : ' after --apply'} (${searched})`);
  if (report.notSearched.length) console.log(`  not searched (project checkouts, dependencies): ${report.notSearched.join(', ')}`);
  if (report.unreadable.length) console.log(`  not read (not JSON, unreadable, or over ${MAX_READ / 1024 / 1024} MiB to search; may still hold a value): ${report.unreadable.join(', ')}`);
  return report;
}

const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
/** Whether `text` holds one of `values`, as it is or as JSON writes it. */
const holds = (text: string, values: readonly string[]) => values.some(value => text.includes(value) || text.includes(escaped(value)));
const gunzipAsync = promisify(gunzip) as (buffer: Buffer, options: { maxOutputLength: number }) => Promise<Buffer>;

/**
 * How many times `text` holds one of `values`, as it is or as JSON writes it (overlapping
 * occurrences counted once). The forms' matches are merged in order as they are found, so memory
 * stays one position per form however many matches a file holds.
 */
function count(text: string | Buffer, values: readonly string[]): number {
  const forms = [...new Set(values.flatMap(value => [value, escaped(value)]))].filter(form => form.length)
    .map(form => ({ form, length: typeof text === 'string' ? form.length : Buffer.byteLength(form), at: text.indexOf(form) }));
  let total = 0, end = -1;
  for (;;) {
    let next: (typeof forms)[number] | undefined;
    for (const form of forms) if (form.at !== -1 && (!next || form.at < next.at || (form.at === next.at && form.length > next.length))) next = form;
    if (!next) return total;
    const from = next.at, to = from + next.length;
    if (from < end) end = Math.max(end, to);
    else { total++; end = to; }
    next.at = text.indexOf(next.form, from + 1);
  }
}

/** The lines of `content`, as views, one at a time. */
function* linesOf(content: Buffer): Generator<Buffer> {
  for (let from = 0; from < content.length;) {
    const end = content.indexOf(0x0a, from);
    const stop = end === -1 ? content.length : end;
    yield content.subarray(from, stop);
    from = stop + 1;
  }
}

/** How a backup starts: core writes the header first with these keys first (`JSON.stringify` keeps their order). */
const BACKUP_START = Buffer.from('{"t":"header","format":"alp-backup",');
const FILE_START = Buffer.from('{"t":"file",');
const DATA_START = Buffer.from('{"t":"data",');
/** A label taken from a backup, its control and direction characters escaped so it cannot change the terminal's output. */
const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Occurrences in gunzipped `content`. An ALP backup (core `state/backup.ts`: JSON lines, a header
 * with `format: 'alp-backup'`, then per file a `file` line followed by `data` lines of base64
 * chunks) is searched file by file in its decoded content, the chunks joined first since a value
 * may cross one; its other lines as they are. Other gzip content is searched as it is.
 */
function searchGzip(content: Buffer, values: readonly string[]): { occurrences: number; inner?: string[] } {
  // Only content that starts as core's header does is read line by line; anything else is searched whole, nothing parsed.
  if (!content.subarray(0, BACKUP_START.length).equals(BACKUP_START)) return { occurrences: count(content, values) };
  const parse = (line: Buffer): any => { try { return JSON.parse(line.toString('utf8')); } catch { return undefined; } };
  let occurrences = 0;
  const inner = new Set<string>();
  let current: { label: string; chunks: Buffer[] } | undefined;
  const finish = () => {
    if (!current) return;
    const found = count(Buffer.concat(current.chunks), values);
    if (found) { occurrences += found; inner.add(current.label); }
    current = undefined;
  };
  for (const line of linesOf(content)) {
    const starts = (prefix: Buffer) => line.subarray(0, prefix.length).equals(prefix);
    const record = starts(DATA_START) || starts(FILE_START) ? parse(line) : undefined;
    if (record?.t === 'data' && typeof record.b === 'string' && current) { current.chunks.push(Buffer.from(record.b, 'base64')); continue; }
    finish();
    if (record?.t === 'file' && typeof record.path === 'string') current = { label: printable(`${typeof record.area === 'string' && record.area !== 'home' ? `${record.area}:` : ''}${record.path}`), chunks: [] };
    // The header, a file's own line, a directory or link entry and the end line: searched as they are.
    const found = count(line, values);
    if (found) { occurrences += found; inner.add('(backup entries)'); }
  }
  finish();
  return { occurrences, inner: [...inner] };
}

/** The record's top-level fields that differ, and `spec`'s one level deeper ("spec.mcpServers"). */
function changedFields(before: any, after: any): string[] {
  const fields: string[] = [];
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    if (before?.[key] === after?.[key]) continue;
    const inner = key === 'spec' && before?.spec && after?.spec && typeof before.spec === 'object' && typeof after.spec === 'object';
    if (!inner) { fields.push(key); continue; }
    for (const sub of new Set([...Object.keys(before.spec), ...Object.keys(after.spec)])) if (before.spec[sub] !== after.spec[sub]) fields.push(`spec.${sub}`);
  }
  return fields;
}

async function list(directory: string): Promise<string[]> {
  // A link in place of a directory is not followed.
  const info = await lstat(directory).catch(() => undefined);
  if (!info?.isDirectory()) return [];
  return readdir(directory).catch((error: any) => { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [] as string[]; throw error; });
}

/** Directories the remaining-values search does not enter: project checkouts and their dependencies (`$ALP_HOME/worktrees` holds git worktrees of the user's projects). */
const NOT_SEARCHED = new Set(['.git', 'node_modules']);

/** The regular files under `directory`, the directories skipped, and those it could not read; links are not followed. */
async function walk(directory: string, home: string): Promise<{ files: string[]; skipped: string[]; failed: string[] }> {
  const files: string[] = [], skipped: string[] = [], failed: string[] = [];
  let names: string[];
  try { names = (await readdir(directory)).sort(); } catch { return { files, skipped, failed: [directory] }; }
  for (const name of names) {
    const file = path.join(directory, name);
    const info = await lstat(file).catch(() => undefined);
    if (!info) { failed.push(file); continue; }
    if (info.isDirectory()) {
      if (NOT_SEARCHED.has(name) || (directory === home && name === 'worktrees')) { skipped.push(file); continue; }
      const inner = await walk(file, home);
      files.push(...inner.files);
      skipped.push(...inner.skipped);
      failed.push(...inner.failed);
    } else if (info.isFile()) files.push(file);
  }
  return { files, skipped, failed };
}

/** `file`'s stats when it is a regular file (not a link); undefined when it is not, or is gone. */
async function regular(file: string) {
  const info = await lstat(file).catch(() => undefined);
  return info?.isFile() ? info : undefined;
}

/** Writes `body` to `file` atomically: a synced temporary file beside it, renamed over it. */
async function rewrite(file: string, body: string) {
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
    await replaceFile(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}
