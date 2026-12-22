import { z } from "zod";
import type {
  AlpToolConfig,
  AlpToolExecutionContext,
  AlpToolResult,
} from "../agent/tools/types.js";
import type { BuiltInToolName } from "../agent/tools/tool-metadata.js";
import { AGENT_MODES } from "./definitions.js";
import { createLibraryAdmin, LibraryChangeError } from "./library-admin.js";
import { PROJECT_LIBRARY_DIRECTORY, type UtracodeLibrary } from "./library.js";
import { markCommandConflicts, SKILL_FILE } from "./skills.js";
import { resolveTier, type UtracodeTier } from "./opt-in.js";
import { MAIN_INSTRUCTIONS } from "./prompts.js";
import {
  planWorker,
  planWorkflowMaker,
  WorkerPlanError,
  type ForkSource,
  type WorkerModelResolver,
  type WorkerPlan,
} from "./worker-plan.js";
import type { ModelCatalog } from "./workflow/model-resolver.js";
import {
  canRunWorkflow,
  MAX_RESULT_PAGE_LENGTH,
  WorkflowToolError,
  type WorkflowService,
} from "./workflow/service.js";

export interface UtracodeCaller {
  id: string;
  cwd: string;
  workspaceId?: string;
  labels: Readonly<Record<string, string>>;
}

export interface RegisterUtracodeToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: AlpToolConfig,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Inputs are validated by the catalog before execution.
    handler: (input: any, context: AlpToolExecutionContext) => Promise<AlpToolResult>,
  ) => void;
  library: UtracodeLibrary;
  resolveCaller: () => UtracodeCaller | null;
  workspaceMetadata: (workspaceId: string) => Promise<Record<string, unknown> | undefined>;
  /** Chooses and validates models, with the default-model fallback. */
  models: { catalog: ModelCatalog; resolve: WorkerModelResolver };
  /** The calling agent's recent conversation and model, for `fork: true`. */
  forkSource: (callerId: string) => Promise<ForkSource>;
  /** Absent when the daemon cannot run workflows. */
  workflows?: WorkflowService;
  /** Creates the agent through the same path as `create_agent`. */
  createWorkerAgent: (plan: WorkerPlan, context: AlpToolExecutionContext) => Promise<AlpToolResult>;
}

const NOT_ENABLED =
  "UtraCode is not enabled for this workspace or session. Ask the user to enable it (host setting enabledByDefault, workspace metadata utracode=true, or agent label paseo.utracode=main).";

function failure(text: string): AlpToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function success(text: string, structuredContent?: unknown): AlpToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
  };
}

function withNotice(result: AlpToolResult, notice: string | undefined): AlpToolResult {
  if (!notice || result.isError) return result;
  const [first, ...rest] = result.content;
  return {
    ...result,
    content: [{ ...first, type: "text", text: `${first?.text ?? ""}\n${notice}` }, ...rest],
  };
}

export function registerUtracodeTools(options: RegisterUtracodeToolsOptions): void {
  const { library, registerTool } = options;

  async function enabledCaller(): Promise<{ caller: UtracodeCaller; tier: UtracodeTier } | null> {
    const caller = options.resolveCaller();
    if (!caller) return null;
    const workspaceMetadata = caller.workspaceId
      ? await options.workspaceMetadata(caller.workspaceId)
      : undefined;
    const tier = resolveTier({
      labels: caller.labels,
      workspaceMetadata,
      enabledByDefault: await library.enabledByDefault(),
    });
    return tier.kind === "off" ? null : { caller, tier };
  }

  registerTool(
    "read_workflow",
    {
      title: "Read UtraCode workflow",
      description:
        "List or read UtraCode workflows (project .alp/workflows, host overrides, then bundled). Omit id to list; use utracode:<id> with create_worker to apply one.",
      inputSchema: {
        id: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Workflow ID, for example code-review. Omit to list."),
      },
    },
    async ({ id }: { id?: string }) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      try {
        if (id === undefined) {
          const [guides, scripts] = await Promise.all([
            library.listGuides(enabled.caller.cwd),
            library.listScripts(enabled.caller.cwd),
          ]);
          const lines = guides.map((guide) =>
            guide.error
              ? `- ${guide.id} [${guide.source}] — invalid: ${guide.error}`
              : `- ${guide.id} [${guide.source}] — ${guide.description}`,
          );
          if (scripts.length) {
            lines.push(
              "",
              "Scripts, run with run_workflow:",
              ...scripts.map((script) => `- utracode:${script.id} [${script.source}]`),
            );
          }
          return success(lines.join("\n"));
        }
        const found = await library.resolveGuide(id, enabled.caller.cwd);
        if (!found)
          return failure("There is no workflow with this ID. Call without id to list them.");
        return success(
          `Reference: utracode:${found.guide.id} (${found.source})\n\n${found.guide.content}`,
        );
      } catch (error) {
        return failure(
          `Could not read the workflow. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  registerTool(
    "read_agent_reference",
    {
      title: "Read UtraCode agent reference",
      description:
        "Read a file from an agent's references/ directory (project .alp/agents, then host, then bundled). Omit path to list the files.",
      inputSchema: {
        agent: z.string().trim().min(1).describe("Agent ID, for example bug-fixer."),
        path: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Relative path in references/. Omit to list."),
      },
    },
    async ({ agent, path }: { agent: string; path?: string }) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      try {
        const found = await library.references(agent, enabled.caller.cwd);
        if (!found) return failure(`Agent "${agent}" has no references.`);
        if (path === undefined) {
          return success(
            [
              `References of ${agent} (${found.source}):`,
              ...found.files.map((file) => `- ${file}`),
            ].join("\n"),
          );
        }
        const text = await library.readReference(agent, path, enabled.caller.cwd);
        return text === undefined
          ? failure(
              `There is no "${path}" in the references of ${agent}. Available: ${found.files.join(", ")}.`,
            )
          : success(text);
      } catch (error) {
        return failure(
          `Could not read the references. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  registerTool(
    "read_project_skill",
    {
      title: "Read skill",
      description: `Read a skill: its ${SKILL_FILE} instructions, or one of its files. Skills live in ${PROJECT_LIBRARY_DIRECTORY}/skills at the project root and in the host's skills directory. Omit name to list them; omit file to read the instructions and list the skill's files.`,
      inputSchema: {
        name: z.string().trim().min(1).optional().describe("Skill name. Omit to list skills."),
        file: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(`Path of a file inside the skill directory. Omit to read ${SKILL_FILE}.`),
      },
    },
    async ({ name, file }: { name?: string; file?: string }) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      const { cwd } = enabled.caller;
      try {
        const skills = markCommandConflicts(
          await library.listSkills(cwd),
          await library.listCommands(cwd),
        );
        if (name === undefined) {
          if (!skills.length) return success("There are no skills here.");
          return success(
            skills
              .map((skill) =>
                skill.status === "ok"
                  ? `- ${skill.name} [${skill.source === "repo" ? "project" : skill.source}] — ${skill.description}`
                  : `- ${skill.name} — cannot be used: ${skill.problem}`,
              )
              .join("\n"),
          );
        }
        const listed = skills.find((skill) => skill.name === name);
        if (listed?.status === "invalid") {
          return failure(`Skill ${name} cannot be used: ${listed.problem}`);
        }
        const found = await library.loadSkill(name, cwd);
        if (!found) return failure(`There is no skill ${name}. Call without name to list them.`);
        if (file === undefined || file === SKILL_FILE) {
          const others = found.files.filter((entry) => entry !== SKILL_FILE);
          return success(
            [
              `Skill ${name}. Skill directory: ${found.dir}`,
              found.skill.body,
              ...(others.length
                ? [`Files in this skill:\n${others.map((entry) => `- ${entry}`).join("\n")}`]
                : []),
            ].join("\n\n"),
            { name, dir: found.dir, files: found.files },
          );
        }
        const text = await library.readSkillFile(name, file, cwd);
        return text === undefined
          ? failure(`Skill ${name} has no file "${file}". Its files: ${found.files.join(", ")}.`)
          : success(text);
      } catch (error) {
        return failure(
          `Could not read the skill. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  const admin = createLibraryAdmin(library);

  /** Saves through the daemon so an agent in a worktree reaches the project root without file prompts. */
  async function saveToProject(
    kind: "workflow" | "agent" | "command" | "skill",
    save: (cwd: string) => Promise<string>,
  ): Promise<AlpToolResult> {
    const enabled = await enabledCaller();
    if (!enabled) return failure(NOT_ENABLED);
    try {
      const file = await save(enabled.caller.cwd);
      return success(`Saved the project ${kind} to ${file}. Commit it to share it with the team.`, {
        file,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof LibraryChangeError) return failure(message);
      if (message.includes("already exists")) {
        return failure(`This project ${kind} already exists. Pass overwrite: true to replace it.`);
      }
      return failure(`Could not save the project ${kind}. ${message}`);
    }
  }

  const overwriteField = z
    .boolean()
    .optional()
    .describe("Replace an existing file with the same id. Default false.");
  const skillNamesField = z
    .array(z.string().trim().min(1))
    .optional()
    .describe("Skills to preload into the system prompt of the Worker that takes this role.");

  registerTool(
    "write_project_workflow",
    {
      title: "Save UtraCode project workflow",
      description: `Create or replace a workflow in the project's ${PROJECT_LIBRARY_DIRECTORY}/workflows/<id>.md at the project root, shared by every workspace of the project and meant to be committed. Alp writes the metadata header; pass only the body in content. Use this instead of writing the file yourself. Do not name a model ID in the body: leave the model to agent defaults or a family name, and pin a full ID only when the user asked for that exact version.`,
      inputSchema: {
        id: z.string().trim().min(1).describe("Kebab-case workflow id, for example code-review."),
        description: z.string().trim().min(1).describe("One line: when to use this workflow."),
        agent: z
          .string()
          .trim()
          .min(1)
          .describe("Lead agent id (project, host or bundled), or worker for the generic role."),
        team: z
          .array(
            z.object({
              agent: z.string().trim().min(1),
              role: z.string().trim().min(1),
              when: z.string().trim().min(1),
            }),
          )
          .optional()
          .describe("Other agents the lead may hand parts to."),
        skills: skillNamesField,
        content: z.string().trim().min(1).describe("The workflow steps in Markdown."),
        overwrite: overwriteField,
      },
      outputSchema: { file: z.string() },
    },
    async (input: {
      id: string;
      description: string;
      agent: string;
      team?: { agent: string; role: string; when: string }[];
      skills?: string[];
      content: string;
      overwrite?: boolean;
    }) =>
      saveToProject("workflow", (cwd) =>
        admin.saveProjectGuide(cwd, {
          guide: {
            id: input.id,
            description: input.description,
            agent: input.agent,
            team: input.team ?? [],
            skills: input.skills ?? [],
            content: input.content,
          },
          overwrite: input.overwrite ?? false,
        }),
      ),
  );

  registerTool(
    "write_project_agent",
    {
      title: "Save UtraCode project agent",
      description: `Create or replace an agent in the project's ${PROJECT_LIBRARY_DIRECTORY}/agents/<id>/AGENT.md at the project root, shared by every workspace of the project and meant to be committed. Alp writes the metadata header; systemPrompt is the body. Project agents cannot use mode bypass.`,
      inputSchema: {
        id: z.string().trim().min(1).describe("Kebab-case agent id, for example api-reviewer."),
        name: z.string().trim().min(1).describe("Display name."),
        description: z.string().trim().min(1).describe("One line: when to pick this agent."),
        systemPrompt: z.string().trim().min(1).describe("The agent's instructions in Markdown."),
        mode: z
          .enum(AGENT_MODES)
          .optional()
          .describe("Permission mode, default or auto. bypass is refused. Default: default."),
        provider: z.enum(["codex", "claude"]).optional(),
        model: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            "A model family (opus, sonnet, haiku, fable, sol, astra, luna, terra) so the agent follows the newest release on the host. Pass a full ID only when the user asked for that exact version.",
          ),
        effort: z.string().trim().min(1).optional(),
        tools: z.array(z.string().trim().min(1)).optional().describe("Allowed built-in tools."),
        disallowedTools: z.array(z.string().trim().min(1)).optional(),
        skills: skillNamesField,
        overwrite: overwriteField,
      },
      outputSchema: { file: z.string() },
    },
    async (input: {
      id: string;
      name: string;
      description: string;
      systemPrompt: string;
      mode?: (typeof AGENT_MODES)[number];
      provider?: "codex" | "claude";
      model?: string;
      effort?: string;
      tools?: string[];
      disallowedTools?: string[];
      skills?: string[];
      overwrite?: boolean;
    }) =>
      saveToProject("agent", (cwd) =>
        admin.saveProjectAgent(cwd, {
          agent: {
            id: input.id,
            name: input.name,
            notes: input.description,
            mode: input.mode ?? "default",
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            tools: input.tools ?? [],
            disallowedTools: input.disallowedTools ?? [],
            skills: input.skills ?? [],
            systemPrompt: input.systemPrompt,
          },
          overwrite: input.overwrite ?? false,
        }),
      ),
  );

  registerTool(
    "write_project_command",
    {
      title: "Save project slash command",
      description: `Create or replace a slash command in ${PROJECT_LIBRARY_DIRECTORY}/commands/<name>.md at the project root, meant to be committed. Only the user fires a command, by typing /name [args]; the template is sent in place of what they typed, with $ARGUMENTS replaced by their args (or argumentDefault). Agents never see or call commands. Use a skill instead for instructions an agent should pick up on its own.`,
      inputSchema: {
        name: z.string().trim().min(1).describe("Kebab-case command name, typed as /name."),
        description: z.string().trim().optional().describe("One line shown in the composer list."),
        argumentHint: z.string().trim().optional().describe("Shown after the name, e.g. [branch]."),
        argumentDefault: z
          .string()
          .trim()
          .optional()
          .describe("What $ARGUMENTS becomes when the user types no args."),
        template: z.string().trim().min(1).describe("The prompt sent for the command."),
        overwrite: overwriteField,
      },
      outputSchema: { file: z.string() },
    },
    async (input: {
      name: string;
      description?: string;
      argumentHint?: string;
      argumentDefault?: string;
      template: string;
      overwrite?: boolean;
    }) =>
      saveToProject("command", (cwd) =>
        admin.saveProjectCommand(cwd, {
          command: input,
          overwrite: input.overwrite ?? false,
        }),
      ),
  );

  registerTool(
    "write_project_skill",
    {
      title: "Save project skill",
      description: `Create or replace a skill in ${PROJECT_LIBRARY_DIRECTORY}/skills/<name>/ at the project root, meant to be committed: ${SKILL_FILE} with its name and description, plus optional files it ships (references, scripts, templates). Every agent in the project sees the skill's name and description and loads it with read_project_skill; the user calls it with /name. Write the description so an agent can tell when the skill applies.`,
      inputSchema: {
        name: z.string().trim().min(1).describe("Kebab-case skill name."),
        description: z
          .string()
          .trim()
          .min(1)
          .describe("What the skill does and when to use it; agents choose skills by this."),
        instructions: z.string().trim().min(1).describe(`The body of ${SKILL_FILE} in Markdown.`),
        files: z
          .array(
            z.object({
              path: z.string().trim().min(1).describe("Relative path, e.g. references/format.md."),
              content: z.string(),
            }),
          )
          .optional()
          .describe("Other files the skill ships; name them in the instructions."),
        overwrite: overwriteField,
      },
      outputSchema: { file: z.string() },
    },
    async (input: {
      name: string;
      description: string;
      instructions: string;
      files?: { path: string; content: string }[];
      overwrite?: boolean;
    }) =>
      saveToProject("skill", (cwd) =>
        admin.saveProjectSkill(cwd, { skill: input, overwrite: input.overwrite ?? false }),
      ),
  );

  registerTool(
    "create_worker",
    {
      title: "Create UtraCode Worker",
      description: `Delegate a task to a Worker in your workspace (UtraCode). You are notified when it finishes, errors or needs permission; do not poll.\n\n${MAIN_INSTRUCTIONS}`,
      inputSchema: {
        title: z.string().trim().min(1).describe("Short name of the work"),
        task: z
          .string()
          .trim()
          .min(1)
          .describe("Handoff: objective, scope, known context and acceptance criteria"),
        workflow: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Workflow: a path in the repo or utracode:<id>"),
        agent: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Specialist agent ID. Overrides the workflow's lead agent."),
        allowSubWorkers: z
          .boolean()
          .optional()
          .describe(
            "Default true. false removes create_worker from this Worker and all its descendants.",
          ),
        provider: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("codex or claude. Defaults to the agent's."),
        model: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Model ID or family (latest available version), optionally provider/model."),
        effort: z.string().trim().min(1).optional().describe("Reasoning effort of the model."),
        fork: z
          .boolean()
          .optional()
          .describe(
            "The Worker also gets your recent conversation (secrets redacted, up to 100 KiB) and keeps your provider and model unless you pass others. Not with agent or workflow.",
          ),
      },
    },
    async (
      request: {
        title: string;
        task: string;
        workflow?: string;
        agent?: string;
        allowSubWorkers?: boolean;
        provider?: string;
        model?: string;
        effort?: string;
        fork?: boolean;
      },
      context: AlpToolExecutionContext,
    ) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      if (context.signal?.aborted) return failure("The request was cancelled.");
      let plan: WorkerPlan;
      try {
        plan = await planWorker({
          library,
          cwd: enabled.caller.cwd,
          caller: enabled.tier,
          request,
          models: options.models,
          fork: request.fork ? await options.forkSource(enabled.caller.id) : undefined,
        });
      } catch (error) {
        if (error instanceof WorkerPlanError) return failure(error.message);
        throw error;
      }
      return withNotice(await options.createWorkerAgent(plan, context), plan.notice);
    },
  );

  registerTool(
    "create_workflow_maker",
    {
      title: "Create UtraCode WorkFlow Maker",
      description:
        "Start a WorkFlow Maker in your workspace to find (or, with allowCreation, write) the workflow for a task. You are notified when it finishes. Main only.",
      inputSchema: {
        task: z
          .string()
          .trim()
          .min(1)
          .describe("Objective, scope and context needed to choose a workflow"),
        allowCreation: z
          .boolean()
          .default(false)
          .describe("Only when the user allows saving a new workflow"),
        provider: z.string().trim().min(1).optional(),
        model: z.string().trim().min(1).optional(),
        effort: z.string().trim().min(1).optional(),
      },
    },
    async (
      request: {
        task: string;
        allowCreation: boolean;
        provider?: string;
        model?: string;
        effort?: string;
      },
      context: AlpToolExecutionContext,
    ) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      if (enabled.tier.kind !== "main") return failure("Chỉ Main được gọi WorkFlow Maker.");
      let plan: WorkerPlan;
      try {
        plan = await planWorkflowMaker({
          library,
          cwd: enabled.caller.cwd,
          task: request.task,
          allowCreation: request.allowCreation,
          request,
          models: options.models,
        });
      } catch (error) {
        if (error instanceof WorkerPlanError) return failure(error.message);
        throw error;
      }
      return withNotice(await options.createWorkerAgent(plan, context), plan.notice);
    },
  );

  const { workflows } = options;
  if (!workflows) return;

  registerTool(
    "run_workflow",
    {
      title: "Run UtraCode workflow script",
      description:
        "Run a workflow script that orchestrates agents in a sandbox. Bundled: utracode:review-verify, fix-bug, security-audit, plan-redteam, predict-change, implement-verify, optimize-metric (read_workflow lists them). You get the result as a message when the run ends; do not poll. Only Main and tier 1 Workers can run workflows.",
      inputSchema: {
        name: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Script in .alp/workflows, a host script, or utracode:<name>"),
        scriptPath: z.string().trim().min(1).optional().describe("Path to a .workflow.js file"),
        args: z.json().optional().describe("JSON value passed to the script (max 128 KiB)"),
        resumeFromRunId: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
          .optional()
          .describe(
            "Run the script again reusing the finished steps of that earlier run. The cache is keyed by prompt, options and agent definition, so a changed step runs again; cached steps cost 0 tokens, so budget.spent() branches may differ.",
          ),
        budget: z
          .strictObject({
            maxTokens: z
              .number()
              .int()
              .nonnegative()
              .optional()
              .describe("Token budget, default 2 million"),
          })
          .optional(),
      },
    },
    async (request: {
      name?: string;
      scriptPath?: string;
      args?: unknown;
      resumeFromRunId?: string;
      budget?: { maxTokens?: number };
    }) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      if (!canRunWorkflow(enabled.tier))
        return failure("Chỉ Main và Worker tầng 1 được chạy workflow.");
      try {
        const accepted = await workflows.run({
          ...request,
          caller: {
            id: enabled.caller.id,
            cwd: enabled.caller.cwd,
            workspaceId: enabled.caller.workspaceId,
            tier: enabled.tier,
          },
        });
        return success(
          `Đã nhận workflow "${accepted.workflow}" (run ${accepted.runId}). Kết quả sẽ được gửi tới bạn khi run xong; không cần polling.`,
          accepted,
        );
      } catch (error) {
        if (error instanceof WorkflowToolError) return failure(error.message);
        return failure(`Không chạy được workflow. ${String(error)}`);
      }
    },
  );

  registerTool(
    "read_workflow_result",
    {
      title: "Read UtraCode workflow result",
      description:
        "Read one chunk of the JSON result of a finished workflow run in this workspace. Use nextOffset to read on.",
      inputSchema: {
        runId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
        offset: z
          .number()
          .int()
          .nonnegative()
          .default(0)
          .describe("Start position in UTF-16 units, from 0"),
        limit: z.number().int().min(1).max(MAX_RESULT_PAGE_LENGTH).default(MAX_RESULT_PAGE_LENGTH),
      },
    },
    async (request: { runId: string; offset: number; limit: number }) => {
      const enabled = await enabledCaller();
      if (!enabled) return failure(NOT_ENABLED);
      try {
        const page = await workflows.readWorkflowResult({
          ...request,
          workspaceId: enabled.caller.workspaceId,
        });
        // Clients read structuredContent first, so the chunk lives there too; the text keeps text-only clients working.
        return success(page.chunk, page);
      } catch (error) {
        if (error instanceof WorkflowToolError) return failure(error.message);
        return failure(`Không đọc được kết quả workflow. ${String(error)}`);
      }
    },
  );
}
