import { createInterface } from "node:readline/promises";

/** The user can be asked something: both the input and the prompt are a terminal. */
export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

/** Asks on stderr (stdout is the command's result) and reads one line. Anything but y/yes is no. */
export async function confirmAnswer(prompt: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`${prompt} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
