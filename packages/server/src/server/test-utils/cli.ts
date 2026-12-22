import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { TestAlpDaemon } from "./alp-daemon.js";

interface CliOptions {
  daemon: Pick<TestAlpDaemon, "port" | "alpHome">;
  args: string[];
  agentId?: string;
  cwd?: string;
}

interface CliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export function runAlpCli({ daemon, args, agentId, cwd }: CliOptions): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--no-warnings",
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("../../../../cli/src/index.ts", import.meta.url)),
        "--host",
        `127.0.0.1:${daemon.port}`,
        ...args,
      ],
      {
        cwd,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([key]) => !key.startsWith("ALP_")),
          ),
          ALP_AGENT_ID: agentId,
          ALP_HOME: daemon.alpHome,
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20_000,
        killSignal: "SIGKILL",
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("close", (exitCode, signal) => {
      if (signal) {
        reject(new Error(`CLI exited on ${signal}:\n${stdout}\n${stderr}`));
      } else {
        resolve({ exitCode, stdout, stderr });
      }
    });
  });
}
