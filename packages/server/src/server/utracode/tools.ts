import { z } from "zod";
import type {
  AlpToolConfig,
  AlpToolExecutionContext,
  AlpToolResult,
} from "../agent/tools/types.js";
import type { BuiltInToolName } from "../agent/tools/tool-metadata.js";
import type { UtracodeLibrary } from "./library.js";
import { resolveTier, type UtracodeTier } from "./opt-in.js";
import { MAIN_INSTRUCTIONS } from "./prompts.js";
import { planWorker, WorkerPlanError, type WorkerPlan } from "./worker-plan.js";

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
  /** Creates the agent through the same path as `create_agent`. */
  createWorkerAgent: (plan: WorkerPlan, context: AlpToolExecutionContext) => Promise<AlpToolResult>;
}

const NOT_ENABLED =
  "UtraCode is not enabled for this workspace or session. Ask the user to enable it (workspace metadata utracode=true, or agent label paseo.utracode=main).";

function failure(text: string): AlpToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function success(text: string, structuredContent?: unknown): AlpToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structuredContent === undefined ? {} : { structuredContent }),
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
    const tier = resolveTier({ labels: caller.labels, workspaceMetadata });
    return tier.kind === "off" ? null : { caller, tier };
  }

  registerTool(
    "read_workflow",
    {
      title: "Read UtraCode workflow",
      description:
        "List or read UtraCode workflows (repo .utracode/workflows, host overrides, then bundled). Omit id to list; use utracode:<id> with create_worker to apply one.",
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
          const guides = await library.listGuides(enabled.caller.cwd);
          return success(
            guides
              .map((guide) =>
                guide.error
                  ? `- ${guide.id} [${guide.source}] — invalid: ${guide.error}`
                  : `- ${guide.id} [${guide.source}] — ${guide.description}`,
              )
              .join("\n"),
          );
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
        "Read a file from an agent's references/ directory (repo, then host, then bundled). Omit path to list the files.",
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
        model: z.string().trim().min(1).optional().describe("Model ID, optionally provider/model."),
        effort: z.string().trim().min(1).optional().describe("Reasoning effort of the model."),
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
        });
      } catch (error) {
        if (error instanceof WorkerPlanError) return failure(error.message);
        throw error;
      }
      return options.createWorkerAgent(plan, context);
    },
  );
}
