import { parse } from "yaml";
import { z } from "zod";

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_DEFINITION_ID_LENGTH = 64;
export const MAX_FILE_BYTES = 128 * 1024;

export const AGENT_MODES = ["default", "auto", "bypass"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

/** Alp mode id per provider for each UtraCode mode. */
export const MODE_IDS = {
  codex: { default: "auto", auto: "auto-review", bypass: "full-access" },
  claude: { default: "default", auto: "auto", bypass: "bypassPermissions" },
} as const;
export type UtracodeProvider = keyof typeof MODE_IDS;

export const MODEL_FAMILIES: Record<UtracodeProvider, readonly string[]> = {
  codex: ["sol", "astra", "luna", "terra"],
  claude: ["opus", "sonnet", "haiku", "fable"],
};

export interface AgentDefinition {
  id: string;
  name: string;
  notes: string;
  mode: AgentMode | undefined;
  provider: UtracodeProvider | undefined;
  model: string | undefined;
  effort: string | undefined;
  tools: string[];
  disallowedTools: string[];
  /** Skills (`.alp/skills`, host) loaded into the role's system prompt. */
  skills: string[];
  systemPrompt: string;
}

export interface TeamMember {
  agent: string;
  role: string;
  when: string;
}

export interface GuideDefinition {
  id: string;
  description: string;
  agent: string;
  team: TeamMember[];
  /** Skills loaded into the system prompt of the Worker that runs the workflow. */
  skills: string[];
  content: string;
}

export class DefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DefinitionError";
  }
}

const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

export function splitFrontmatter(source: string): { metadata: unknown; body: string } | null {
  const parts = source.match(FRONTMATTER);
  if (!parts) return null;
  try {
    return { metadata: parse(parts[1] ?? ""), body: parts[2] ?? "" };
  } catch (error) {
    throw new DefinitionError(
      `Invalid YAML metadata. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const toolName = z.string().trim().min(1);
const toolList = z
  .union([
    z.array(toolName),
    z.string().transform((value) => value.split(",").map((v) => v.trim())),
  ])
  .pipe(z.array(toolName))
  .optional();
const skillList = z
  .union([
    z.array(z.string().trim().regex(SLUG_PATTERN)),
    z.string().transform((value) => value.split(",").map((v) => v.trim())),
  ])
  .pipe(z.array(z.string().regex(SLUG_PATTERN, "Skill names are lowercase slugs.")))
  .optional();
const workerMetadata = z.strictObject({
  name: z.string().regex(SLUG_PATTERN),
  displayName: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1),
  tools: toolList,
  disallowedTools: toolList,
  skills: skillList,
});
const agentMetadata = workerMetadata
  .extend({
    mode: z.enum(AGENT_MODES),
    provider: z.enum(["codex", "claude"]).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    effort: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((value, context) => {
    const qualified = value.model?.match(/^(codex|claude)\/(.+)$/)?.[1];
    if (value.provider && qualified && value.provider !== qualified) {
      context.addIssue({
        code: "custom",
        path: ["model"],
        message: `Provider "${value.provider}" conflicts with the "${qualified}" prefix of model "${value.model}".`,
      });
    }
  });

export function parseAgentSource(id: string, source: string): AgentDefinition {
  const parts = splitFrontmatter(source);
  if (!parts)
    throw new DefinitionError("AGENT.md must start with YAML metadata between --- lines.");
  if (!parts.body.trim())
    throw new DefinitionError("AGENT.md needs instructions after the metadata.");
  // The worker role is a plain role: it carries no mode or model defaults.
  const schema = id === "worker" ? workerMetadata : agentMetadata;
  const result = schema.safeParse(parts.metadata);
  if (!result.success) throw new DefinitionError(z.prettifyError(result.error));
  const data = result.data as z.output<typeof agentMetadata> & { mode?: AgentMode };
  return {
    id,
    name: data.displayName ?? data.name,
    notes: data.description,
    mode: data.mode,
    provider: data.provider,
    model: data.model,
    effort: data.effort,
    tools: data.tools ?? [],
    disallowedTools: data.disallowedTools ?? [],
    skills: [...new Set(data.skills ?? [])],
    systemPrompt: parts.body.trim(),
  };
}

const guideMetadata = z.object({
  description: z.string().trim().min(1),
  agent: z.string().trim().min(1),
  team: z
    .array(
      z.object({
        agent: z.string().trim().min(1),
        role: z.string().trim().min(1),
        when: z.string().trim().min(1),
      }),
    )
    .optional(),
  skills: skillList,
});

export function parseGuideSource(id: string, source: string): GuideDefinition {
  const parts = splitFrontmatter(source);
  if (!parts) throw new DefinitionError("Workflow needs YAML metadata with description and agent.");
  const result = guideMetadata.safeParse(parts.metadata);
  if (!result.success) throw new DefinitionError(z.prettifyError(result.error));
  return {
    id,
    description: result.data.description,
    agent: result.data.agent,
    team: result.data.team ?? [],
    skills: [...new Set(result.data.skills ?? [])],
    content: source,
  };
}

/** The workflow text without its metadata block. */
export function guideBody(content: string): string {
  return splitFrontmatter(content)?.body ?? content;
}

/**
 * Claude Code built-in tools. Claude blocks by a fixed list, so a new built-in must be added here
 * or an agent with a `tools` allowlist keeps it. MCP tools (`mcp__*`) are never in this list.
 */
export const CLAUDE_BUILTIN_TOOLS = [
  "Agent",
  "Task",
  "AskUserQuestion",
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "Read",
  "Write",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Skill",
  "ToolSearch",
  "TaskCreate",
  "TaskUpdate",
  "TaskStop",
  "KillShell",
  "KillBash",
  "Monitor",
  "TodoWrite",
  "ExitPlanMode",
  "Workflow",
  "ScheduleWakeup",
  "ListAgents",
  "ReportFindings",
  "SendMessage",
  "CronCreate",
  "CronDelete",
  "CronList",
  "RemoteTrigger",
  "EnterWorktree",
  "ExitWorktree",
  "EnterPlanMode",
  "PushNotification",
  "TaskGet",
  "TaskList",
  "TaskOutput",
  "LSP",
  "NotebookRead",
] as const;

// ToolSearch only loads MCP tool schemas (create_worker and friends); each tool still checks its
// own permission. Blocking it would leave an agent with an allowlist unable to call any MCP tool.
const ALWAYS_ALLOWED_TOOLS = new Set(["toolsearch"]);

/**
 * Hard tool limits for a role. Claude takes `disallowedTools` = (built-ins - tools - ToolSearch)
 * plus the role's own list. Codex has no equivalent switch, so it only gets the prompt note.
 */
export function roleProviderOptions(
  provider: string,
  role: { tools?: readonly string[]; disallowedTools?: readonly string[] },
): { disallowedTools: string[] } | undefined {
  if (provider !== "claude") return undefined;
  const { tools = [], disallowedTools = [] } = role;
  if (!tools.length)
    return disallowedTools.length ? { disallowedTools: [...disallowedTools] } : undefined;
  const allowed = new Set(tools.map((tool) => tool.toLowerCase()));
  const blocked = new Set<string>([
    ...CLAUDE_BUILTIN_TOOLS.filter(
      (tool) => !allowed.has(tool.toLowerCase()) && !ALWAYS_ALLOWED_TOOLS.has(tool.toLowerCase()),
    ),
    ...disallowedTools,
  ]);
  return { disallowedTools: [...blocked] };
}
