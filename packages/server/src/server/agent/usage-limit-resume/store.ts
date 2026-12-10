import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeJsonFileAtomic } from "../../atomic-file.js";

const recordSchema = z.object({
  id: z.string().min(1),
  agentId: z.string().min(1),
  limitedAt: z.iso.datetime(),
  /** Null when neither the provider nor a known usage window named one. */
  resetsAt: z.iso.datetime().nullable(),
  resumeAt: z.iso.datetime(),
  /** waiting: for `resumeAt`. sent: in the agent's message queue. running: its turn has it. */
  phase: z.enum(["waiting", "sent", "running"]),
  /** Names this continuation's message. Each new wait gets the next number. */
  round: z.number().int().nonnegative(),
  /** Continuations in a row that met the limit again without doing any work. */
  fruitless: z.number().int().nonnegative(),
  /** Continuations in a row that failed for another reason without doing any work. */
  failures: z.number().int().nonnegative(),
});

/** One agent's wait for its usage limit. An agent has at most one. */
export type UsageLimitResumeRecord = z.infer<typeof recordSchema>;

export interface UsageLimitResumeStore {
  load(): Promise<UsageLimitResumeRecord[]>;
  save(records: UsageLimitResumeRecord[]): Promise<void>;
}

export function createJsonUsageLimitResumeStore(alpHome: string): UsageLimitResumeStore {
  const file = join(alpHome, "usage-limit-resumes.json");
  return {
    async load() {
      try {
        return z.array(recordSchema).parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    },
    save: (records) => writeJsonFileAtomic(file, records),
  };
}
