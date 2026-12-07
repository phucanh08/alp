import { z } from "zod";
import type { BuiltInToolName } from "../agent/tools/tool-metadata.js";
import {
  AlpToolInputError,
  type AlpToolConfig,
  type AlpToolExecutionContext,
  type AlpToolResult,
} from "../agent/tools/types.js";
import {
  PROJECT_MEMORY_INDEX,
  ProjectMemoryError,
  deleteProjectMemoryFile,
  parseProjectMemoryTopic,
  readProjectMemoryFile,
  readProjectMemorySnapshot,
  writeProjectMemoryIndex,
  writeProjectMemoryTopic,
  type ProjectMemoryLocation,
  type ProjectMemorySnapshot,
  type ProjectMemoryTopicEntry,
} from "./project-memory.js";

export interface RegisterProjectMemoryToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: AlpToolConfig,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Inputs are validated by the catalog before execution.
    handler: (input: any, context: AlpToolExecutionContext) => Promise<AlpToolResult>,
  ) => void;
  /** The calling agent's project memory, or null outside a project workspace or when it is off. */
  resolveLocation: () => Promise<ProjectMemoryLocation | null>;
}

const NO_PROJECT =
  "Project memory needs an agent that runs in a project workspace with project memory on; this agent has none. Memory is off where UtraCode is off for the workspace.";

const fileField = z
  .string()
  .min(1)
  .describe(`Markdown file name inside the project memory folder, e.g. "${PROJECT_MEMORY_INDEX}".`);

const metadataMap = z.record(z.string(), z.unknown());

const topicSchema = z.object({
  file: z.string(),
  status: z.enum(["ok", "invalid"]),
  name: z.string().optional(),
  description: z.string().optional(),
  metadata: metadataMap.optional(),
  problem: z.string().optional(),
});

interface WriteInput {
  file: string;
  content: string;
  name?: string;
  description?: string;
  metadata?: Record<string, unknown>;
}

function textResult(text: string, structuredContent: Record<string, unknown>): AlpToolResult {
  return { content: [{ type: "text", text }], structuredContent };
}

function listSummary(snapshot: ProjectMemorySnapshot): string {
  if (snapshot.topics.length > 0) {
    return `Topic files:\n${snapshot.topics.map(topicLine).join("\n")}`;
  }
  return snapshot.index ? "No topic files yet." : "Project memory is empty.";
}

function topicLine(topic: ProjectMemoryTopicEntry): string {
  return topic.status === "ok"
    ? `- ${topic.file} | ${topic.name}: ${topic.description}`
    : `- ${topic.file}: metadata header unreadable (${topic.problem})`;
}

/**
 * The metadata of a topic write: the name/description/metadata fields, or a header the agent put in
 * the content instead. Both at once is ambiguous and refused.
 */
function topicWrite(input: WriteInput): { meta: unknown; body: string } {
  const hasFields = input.name !== undefined || input.description !== undefined;
  const embedded = parseProjectMemoryTopic(input.content);
  if (hasFields) {
    if (embedded.status === "ok") {
      throw new ProjectMemoryError(
        "Pass the metadata either in name/description/metadata or as a --- header in content, not both.",
      );
    }
    return {
      meta: { name: input.name, description: input.description, metadata: input.metadata },
      body: input.content,
    };
  }
  if (embedded.status === "ok") {
    return {
      meta: { ...embedded.meta, ...(input.metadata ? { metadata: input.metadata } : {}) },
      body: embedded.body,
    };
  }
  throw new ProjectMemoryError(
    `Topic file "${input.file}" needs name and description (and optional metadata) alongside its content.`,
  );
}

export function registerProjectMemoryTools(options: RegisterProjectMemoryToolsOptions): void {
  const withLocation = async <T>(run: (location: ProjectMemoryLocation) => Promise<T>) => {
    const location = await options.resolveLocation();
    if (!location) throw new AlpToolInputError(NO_PROJECT);
    try {
      return await run(location);
    } catch (error) {
      if (error instanceof ProjectMemoryError) throw new AlpToolInputError(error.message);
      throw error;
    }
  };

  options.registerTool(
    "list_project_memory",
    {
      title: "List project memory",
      description: `Return the project's ${PROJECT_MEMORY_INDEX} index and each topic file's metadata (name, description, optional metadata), without topic bodies. Use it to decide which topics to read.`,
      inputSchema: {},
      outputSchema: {
        directory: z.string(),
        index: z.string().nullable(),
        indexTruncated: z.boolean(),
        topics: z.array(topicSchema),
      },
    },
    async () =>
      withLocation(async (location) => {
        const snapshot = await readProjectMemorySnapshot(location);
        const result = {
          directory: location.dir,
          index: snapshot.index?.content ?? null,
          indexTruncated: snapshot.index?.truncated ?? false,
          topics: snapshot.topics,
        };
        return textResult(listSummary(snapshot), result);
      }),
  );

  options.registerTool(
    "read_project_memory",
    {
      title: "Read project memory",
      description: `Read one memory file in full. For a topic file it returns the metadata and the body; read a topic only when its description matters to your task.`,
      inputSchema: { file: fileField },
      outputSchema: {
        file: z.string(),
        content: z.string(),
        name: z.string().optional(),
        description: z.string().optional(),
        metadata: metadataMap.optional(),
        problem: z.string().optional(),
      },
    },
    async ({ file }: { file: string }) =>
      withLocation(async (location) => {
        const text = await readProjectMemoryFile(location, file);
        if (file === PROJECT_MEMORY_INDEX) return textResult(text, { file, content: text });
        const topic = parseProjectMemoryTopic(text);
        if (topic.status === "invalid") {
          return textResult(text, { file, content: text, problem: topic.problem });
        }
        return textResult(topic.body, { file, ...topic.meta, content: topic.body });
      }),
  );

  options.registerTool(
    "write_project_memory",
    {
      title: "Write project memory",
      description: `Create or replace one memory file. For ${PROJECT_MEMORY_INDEX} pass only content: the one-line-per-topic index. For a topic file pass name, a one-line description and optional metadata; content is the body, written after a metadata header Alp adds. Update ${PROJECT_MEMORY_INDEX} when you add or remove a topic.`,
      inputSchema: {
        file: fileField,
        content: z.string().describe("The body of the file (for MEMORY.md, the whole index)."),
        name: z.string().optional().describe("Topic files: a short title."),
        description: z
          .string()
          .optional()
          .describe(
            "Topic files: one line saying what the topic holds, specific enough to judge relevance without reading it.",
          ),
        metadata: metadataMap
          .optional()
          .describe(
            "Topic files, optional: extra fields such as { type: 'rule' | 'decision' | 'pitfall' | 'reference' }.",
          ),
      },
      outputSchema: { file: z.string(), bytes: z.number() },
    },
    async (input: WriteInput) =>
      withLocation(async (location) => {
        const { file } = input;
        if (file === PROJECT_MEMORY_INDEX) {
          if (input.name !== undefined || input.description !== undefined || input.metadata) {
            throw new ProjectMemoryError(
              `${PROJECT_MEMORY_INDEX} is the index and takes only content, no name, description or metadata.`,
            );
          }
          await writeProjectMemoryIndex(location, input.content);
        } else {
          await writeProjectMemoryTopic(location, file, topicWrite(input));
        }
        const bytes = Buffer.byteLength(await readProjectMemoryFile(location, file), "utf8");
        return textResult(`Saved ${file} (${bytes} bytes).`, { file, bytes });
      }),
  );

  options.registerTool(
    "delete_project_memory",
    {
      title: "Delete project memory",
      description: `Delete one topic file from the project's memory. ${PROJECT_MEMORY_INDEX} cannot be deleted; remove its line from the index too.`,
      inputSchema: { file: fileField },
      outputSchema: { file: z.string(), deleted: z.boolean() },
    },
    async ({ file }: { file: string }) =>
      withLocation(async (location) => {
        await deleteProjectMemoryFile(location, file);
        return textResult(`Deleted ${file}.`, { file, deleted: true });
      }),
  );
}
