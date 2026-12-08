import type { UtracodeLibraryChange } from "@alp/protocol/messages";
import { createLibraryAdmin, LibraryChangeError } from "./library-admin.js";
import type { UtracodeLibrary } from "./library.js";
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
      return {
        entries: await admin.summaries(cwd),
        disabledProviders: await library.disabledProviders(),
        enabledByDefault: await library.enabledByDefault(),
        hostRoot: await library.hostRoot(),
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
    errorText: message,
  };
}

export type UtracodeSessionApi = ReturnType<typeof createUtracodeSessionApi>;
