import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import { redactSecrets } from "./redact.js";

// Caps for the whole fork context and for each entry (UTF-8 bytes).
export const FORK_CONTEXT_LIMIT = 100 * 1024;
const ENTRY_LIMIT = 8 * 1024;
const HEADER =
  "## Context fork từ agent cha\n\nDưới đây là phần gần nhất của hội thoại agent cha (cũ → mới). Dùng làm bối cảnh, không lặp lại công việc đã xong.";
const OMITTED_MARKER = "[…đã lược phần cũ hơn…]";

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

// Cuts by bytes, keeping the start and never splitting a multi-byte character.
function clip(text: string, limit: number) {
  if (bytes(text) <= limit) return text;
  let end = Math.min(text.length, limit);
  while (end > 0 && bytes(text.slice(0, end)) > limit) end--;
  return text.slice(0, end);
}

export function renderForkItem(item: AgentTimelineItem): string | undefined {
  switch (item.type) {
    case "user_message":
      return `[Người dùng] ${item.text}`;
    case "assistant_message":
      return `[Agent] ${item.text}`;
    case "tool_call":
      return `[Công cụ ${item.name}: ${item.status}]`;
    default:
      return undefined;
  }
}

/** The newest lines that fit `limit`, oldest first, redacted before clipping. */
export function selectRecentLines(lines: string[], limit = FORK_CONTEXT_LIMIT) {
  let used = bytes(HEADER) + bytes(OMITTED_MARKER) + 4;
  const kept: string[] = [];
  for (let index = lines.length - 1; index >= 0; index--) {
    const room = limit - used - 1;
    if (room <= 0) break;
    // Redact first so a secret is never cut into a piece that no pattern matches.
    const source = redactSecrets(lines[index] ?? "");
    let line = clip(source, Math.min(ENTRY_LIMIT, room));
    if (line.length < source.length) line += " […]";
    const size = bytes(line) + 1;
    if (used + size > limit) break;
    kept.push(line);
    used += size;
  }
  kept.reverse();
  return { lines: kept, truncated: kept.length < lines.length };
}

export function formatForkContext(
  timeline: readonly AgentTimelineItem[],
  limit = FORK_CONTEXT_LIMIT,
) {
  const lines = timeline.flatMap((item) => renderForkItem(item) ?? []);
  const { lines: kept, truncated } = selectRecentLines(lines, limit);
  const text = [HEADER, ...(truncated ? [OMITTED_MARKER] : []), ...kept].join("\n");
  return { text, bytes: bytes(text) };
}
