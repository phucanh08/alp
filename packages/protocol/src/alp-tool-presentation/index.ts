import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import { getAlpToolLeafName, isAlpToolName } from "../tool-name-normalization.js";
import { getAlpToolEntry, ALP_TOOL_CATALOG, type AlpToolName } from "./catalog.js";
import { toSummaryText } from "./summary-text.js";

export { legacyAgentNotificationToolCall } from "./agent-message.js";
export {
  buildAlpToolDetailSections,
  type AlpToolDetailField,
  type AlpToolDetailSection,
} from "./detail-sections.js";
export { MAX_SUMMARY_CHARS } from "./summary-text.js";
export type { AlpToolName };

export interface AlpToolDisplayInput {
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail;
  /** Title of the agent named by the call's `agentId`, when the caller knows it. */
  targetAgentTitle?: string;
}

export interface AlpToolDisplay {
  displayName: string;
  summary?: string;
}

export const ALP_TOOL_NAMES = Object.keys(ALP_TOOL_CATALOG) as readonly AlpToolName[];

/** Returns null for tools outside the Alp namespace. */
export function buildAlpToolDisplay(input: AlpToolDisplayInput): AlpToolDisplay | null {
  // Canonical details own internal lifecycle rows such as worktree setup.
  if (input.detail.type !== "unknown") return null;
  const leafName = alpLeafName(input.toolName, input.mcp);
  if (!leafName) return null;
  const entry = getAlpToolEntry(leafName);
  if (!entry) return { displayName: humanizeLeafName(leafName) };

  const toolInput = readToolInput(input.detail);
  const targetAgent = input.targetAgentTitle ?? readString(toolInput.agentId);
  const summary = formatContext(entry.context?.(toolInput, targetAgent));
  return { displayName: entry.label, ...(summary ? { summary } : {}) };
}

/** A semantic action label for summaries, sharing the tool presentation catalog. */
export function getAlpToolActionLabel(toolName: string, mcp?: McpToolIdentity): string | null {
  const leafName = alpLeafName(toolName, mcp);
  if (!leafName) return null;
  return getAlpToolEntry(leafName)?.completedLabel ?? humanizeLeafName(leafName);
}

/** The agent a Alp call acts on, so callers can resolve its title. */
export function getAlpToolTargetAgentId(
  toolName: string,
  detail: ToolCallDetail | undefined,
  mcp?: McpToolIdentity,
): string | null {
  if (!detail || !alpLeafName(toolName, mcp)) return null;
  return readString(readToolInput(detail).agentId) ?? null;
}

function alpLeafName(toolName: string, mcp: McpToolIdentity | undefined): string | null {
  if (isAlpToolName(toolName, mcp)) return getAlpToolLeafName(toolName, mcp);
  if (mcp) return null;
  const normalized = toolName.trim().toLowerCase();
  return normalized.startsWith("paseo_") && !normalized.startsWith("paseo__")
    ? normalized.slice("paseo_".length)
    : null;
}

function readToolInput(detail: ToolCallDetail): Readonly<Record<string, unknown>> {
  if (detail.type !== "unknown") return {};
  const value = detail.input;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function formatContext(value: unknown): string | undefined {
  if (typeof value === "string") return toSummaryText(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const [first, ...rest] = value;
    const head = typeof first === "string" ? toSummaryText(first) : undefined;
    if (!head) return undefined;
    return rest.length > 0 ? `${head} +${rest.length}` : head;
  }
  return undefined;
}

function humanizeLeafName(leafName: string): string {
  const sentence = leafName
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
  return `${sentence[0]?.toUpperCase() ?? ""}${sentence.slice(1)}`;
}
