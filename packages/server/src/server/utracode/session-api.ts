import type { UtracodeLibraryChange } from "@alp/protocol/messages";
import { createLibraryAdmin, LibraryChangeError } from "./library-admin.js";
import type { UtracodeLibrary } from "./library.js";
import { markCommandConflicts, renderSkillInvocation, type SkillEntry } from "./skills.js";
import { WorkflowToolError, type WorkflowService } from "./workflow/service.js";

/** What the session RPCs of the UtraCode screens call. Errors come back as text for the UI. */
export function createUtracodeSessionApi(input: {
  library: UtracodeLibrary;
  workflows: WorkflowService;
}) {
  const { library, workflows } = input;
  const admin = createLibraryAdmin(library);
  const message = (error: unknown): string => {
    if (error instanceof LibraryChangeError || error instanceof WorkflowToolError)
      return error.message;
    return error instanceof Error ? error.message : String(error);
  };

  return {
    async snapshot(cwd: string) {
      const commands = await library.listCommands(cwd);
      const skills = markCommandConflicts(await library.listSkills(cwd), commands);
      return {
        entries: await admin.summaries(cwd),
        disabledProviders: await library.disabledProviders(),
        enabledByDefault: await library.enabledByDefault(),
        mainMode: await library.mainMode(),
        hostRoot: await library.hostRoot(),
        commands: commands.map((entry) =>
          entry.status === "ok"
            ? {
                name: entry.command.name,
                description: entry.command.description,
                source: entry.source,
              }
            : { name: entry.name, description: "", source: entry.source, error: entry.problem },
        ),
        skills: skills.map((entry) =>
          entry.status === "ok"
            ? {
                name: entry.name,
                description: entry.description,
                source: entry.source,
                path: entry.dir,
              }
            : {
                name: entry.name,
                description: "",
                source: entry.source,
                path: entry.dir,
                error: entry.problem,
              },
        ),
      };
    },
    getEntry: (cwd: string, kind: "agent" | "guide" | "script", id: string) =>
      admin.getEntry(cwd, kind, id),
    async apply(change: UtracodeLibraryChange) {
      // Saving a guide checks its agents against the host and bundled layers.
      await admin.apply(change, await library.hostRoot());
    },
    listRuns: (workspaceId: string) => workflows.listRuns(workspaceId),
    resume: (request: { workspaceId: string; runId: string; decisions?: unknown }) =>
      workflows.resume(request),
    enabledByDefault: () => library.enabledByDefault(),
    /** Slash commands for an agent or draft in `cwd`: project, host, then bundled. */
    commands: (cwd: string) => library.listCommands(cwd),
    /** Skills in `cwd`; one that shares a name with a command is invalid. */
    async skills(cwd: string): Promise<SkillEntry[]> {
      return markCommandConflicts(await library.listSkills(cwd), await library.listCommands(cwd));
    },
    /** The message `/name args` becomes for a skill, or null when there is no such skill. */
    async renderSkill(name: string, args: string, cwd: string): Promise<string | null> {
      const found = await library.loadSkill(name, cwd);
      return found
        ? renderSkillInvocation({ skill: found.skill, args, dir: found.dir, files: found.files })
        : null;
    },
    errorText: message,
  };
}

export type UtracodeSessionApi = ReturnType<typeof createUtracodeSessionApi>;
