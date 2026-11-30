/**
 * The steers and answers an assignment received after its brief, repeated to it after a
 * compaction with the brief (ALPD §57, t-55bb.3): the runtime's summary may drop them, and a
 * later steer can change what the brief asked for.
 *
 * Bound: newest first. A later instruction supersedes an earlier one more often than the
 * reverse, so when they do not all fit the oldest are left out, and the note says how many.
 */

export type Received = {
  kind: 'steer' | 'answer';
  /** Who sent it: the requester's agent name, or `user`. */
  from: string;
  body: string;
  at: number;
};

/** How many a session keeps (and the live book stores); older ones are dropped. */
export const RECEIVED_KEPT = 20;
/** How much of one message is kept. */
export const RECEIVED_ITEM_CHARS = 1500;
/** The most the restore note's section of them takes, heading included. */
export const RECEIVED_CHARS = 6000;

const HEADING = 'The steers and answers you received after the brief, oldest first (a later one overrides an earlier one):';

/** `text` cut to `limit` characters with an ellipsis, never between the two halves of a surrogate pair. */
function shorten(text: string, limit: number) {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/.test(text[limit - 2] ?? '') ? limit - 2 : limit - 1;
  return `${text.slice(0, end)}…`;
}

/** The latest time a Date holds; a larger `at` from a corrupt live book would make toISOString throw. */
const MAX_TIME = 8.64e15;
const validTime = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at) && Math.abs(at) <= MAX_TIME;

/** `list` with `item` added at its end, its body cut to RECEIVED_ITEM_CHARS, keeping the newest RECEIVED_KEPT. */
export function remember(list: readonly Received[] | undefined, item: Received): Received[] {
  return [...list ?? [], { ...item, body: shorten(item.body.trim(), RECEIVED_ITEM_CHARS) }].slice(-RECEIVED_KEPT);
}

/** Entries read back from the live book; anything malformed, including a time outside the Date range, is dropped. */
export function receivedFrom(value: unknown): Received[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = value.filter((item): item is Received => !!item && typeof item === 'object' &&
    (item.kind === 'steer' || item.kind === 'answer') && typeof item.from === 'string' && typeof item.body === 'string' && validTime(item.at));
  return kept.length ? kept.slice(-RECEIVED_KEPT).map(({ kind, from, body, at }) => ({ kind, from, body: shorten(body, RECEIVED_ITEM_CHARS), at })) : undefined;
}

const line = (item: Received) => `- ${item.kind} from ${item.from} at ${validTime(item.at) ? `${new Date(item.at).toISOString().slice(11, 19)}Z` : 'an unknown time'}:\n${item.body}`;

/** The restore note's section, at most RECEIVED_CHARS long, or undefined when there is none. */
export function renderReceived(list: readonly Received[] | undefined, limit = RECEIVED_CHARS): string | undefined {
  if (!list?.length) return undefined;
  const lines: string[] = [];
  // The worst-case omission line, reserved so adding it never breaks the bound.
  const reserve = `\n(${list.length} earlier ones left out)`.length;
  let size = HEADING.length;
  for (let index = list.length - 1; index >= 0; index--) {
    const next = line(list[index]);
    if (size + 1 + next.length + reserve > limit) {
      // The newest always shows, cut to fit, so a long last steer is never lost entirely.
      if (!lines.length) lines.unshift(shorten(next, limit - size - 1 - reserve));
      break;
    }
    lines.unshift(next);
    size += 1 + next.length;
  }
  const omitted = list.length - lines.length;
  return [HEADING, ...lines, ...(omitted ? [`(${omitted} earlier ${omitted === 1 ? 'one' : 'ones'} left out)`] : [])].join('\n');
}
