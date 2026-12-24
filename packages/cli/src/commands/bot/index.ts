import { Command } from "commander";
import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";
import type { BotProfile } from "@alp/protocol/bots";
import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  ListResult,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions, collectMultiple } from "../../utils/command-options.js";
import { createBotTaskCommand } from "./task.js";

interface GrantRow {
  id: string;
  server: string;
  directory: string;
  since: string;
  expires: string;
}

const grantSchema: OutputSchema<GrantRow> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id", width: 16 },
    { header: "HOST", field: "server", width: 18 },
    { header: "DIRECTORY", field: "directory", width: 40 },
    { header: "SINCE", field: "since", width: 26 },
    { header: "EXPIRES", field: "expires", width: 26 },
  ],
};

interface RevokeRow {
  id: string;
  status: string;
}

const revokeSchema: OutputSchema<RevokeRow> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id", width: 16 },
    { header: "STATUS", field: "status", width: 12 },
  ],
};

function toRow(grant: BotAutonomyGrant): GrantRow {
  return {
    id: grant.id,
    server: grant.serverId,
    directory: grant.directory,
    since: grant.createdAt,
    expires: grant.expiresAt ?? "never",
  };
}

async function connect(options: CommandOptions) {
  const client = await connectToDaemon({ target: options.daemonTarget });
  if (!client.supportsBotAutonomy()) {
    await client.close().catch(() => {});
    throw {
      code: "BOT_AUTONOMY_UNSUPPORTED",
      message: "This daemon does not support Bot autonomy grants. Update it first.",
    } satisfies CommandError;
  }
  return client;
}

export async function runListCommand(
  options: CommandOptions,
  _command: Command,
): Promise<ListResult<GrantRow>> {
  const client = await connect(options);
  try {
    const grants = await client.listBotAutonomyGrants();
    return { type: "list", data: grants.map(toRow), schema: grantSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runRevokeCommand(
  id: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<RevokeRow>> {
  const client = await connect(options);
  try {
    const revoked = await client.revokeBotAutonomyGrant(id);
    if (!revoked) {
      throw { code: "GRANT_NOT_FOUND", message: `No active grant ${id}` } satisfies CommandError;
    }
    return { type: "single", data: { id, status: "revoked" }, schema: revokeSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

interface BotRow {
  id: string;
  name: string;
  icon: string;
  specialty: string;
  provider: string;
  projects: string;
  directory: string;
}

const botSchema: OutputSchema<BotRow> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id", width: 20 },
    { header: "NAME", field: "name", width: 20 },
    { header: "ICON", field: "icon", width: 6 },
    { header: "SPECIALTY", field: "specialty", width: 28 },
    { header: "PROVIDER", field: "provider", width: 22 },
    { header: "PROJECTS", field: "projects", width: 10 },
    { header: "DIRECTORY", field: "directory", width: 40 },
  ],
};

function describeProvider(bot: BotProfile): string {
  if (!bot.provider) return "-";
  if (!bot.model) return bot.provider;
  const model = `${bot.provider}/${bot.model}`;
  return bot.thinkingOptionId ? `${model} (${bot.thinkingOptionId})` : model;
}

function toBotRow(bot: BotProfile): BotRow {
  return {
    id: bot.id,
    name: bot.name ?? "-",
    icon: bot.icon ?? "-",
    specialty: bot.specialty || "-",
    provider: describeProvider(bot),
    projects: String(bot.projects.length),
    directory: bot.directory,
  };
}

async function connectBots(options: CommandOptions) {
  const client = await connectToDaemon({ target: options.daemonTarget });
  if (!client.supportsBots()) {
    await client.close().catch(() => {});
    throw {
      code: "BOTS_UNSUPPORTED",
      message: "This daemon does not support several Bots. Update it first.",
    } satisfies CommandError;
  }
  return client;
}

/** The words that clear an optional value on `edit`, as `Icon: none` does in the Bot's memory. */
const CLEAR_WORD = "none";
function clearable(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  const text = String(value);
  return text.toLowerCase() === CLEAR_WORD ? null : text;
}

/** A daemon refusal is a message for the user, not a crash with a stack trace. */
async function asCommandError<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw {
      code: "BOT_REQUEST_FAILED",
      message: error instanceof Error ? error.message : String(error),
    } satisfies CommandError;
  }
}

export async function runBotListCommand(
  options: CommandOptions,
  _command: Command,
): Promise<ListResult<BotRow>> {
  const client = await connectBots(options);
  try {
    const bots = await asCommandError(() => client.listBots());
    return { type: "list", data: bots.map(toBotRow), schema: botSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runBotAddCommand(
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<BotRow>> {
  const client = await connectBots(options);
  try {
    const bot = await asCommandError(() =>
      client.createBot({
        name: String(options.name ?? ""),
        icon: options.icon === undefined ? undefined : String(options.icon),
        specialty: options.specialty === undefined ? undefined : String(options.specialty),
        provider: options.provider === undefined ? undefined : String(options.provider),
        model: options.model === undefined ? undefined : String(options.model),
        thinkingOptionId: options.thinking === undefined ? undefined : String(options.thinking),
        projects: (options.project as string[] | undefined) ?? undefined,
      }),
    );
    return { type: "single", data: toBotRow(bot), schema: botSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runBotEditCommand(
  id: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<BotRow>> {
  const client = await connectBots(options);
  try {
    const given = (options.project as string[] | undefined) ?? [];
    let projects: string[] | undefined = given.length > 0 ? given : undefined;
    if (options.clearProjects) projects = [];
    const bot = await asCommandError(() =>
      client.updateBot({
        id,
        name: options.name === undefined ? undefined : String(options.name),
        icon: clearable(options.icon),
        specialty: options.specialty === undefined ? undefined : String(options.specialty),
        provider: clearable(options.provider),
        model: clearable(options.model),
        thinkingOptionId: clearable(options.thinking),
        projects,
      }),
    );
    return { type: "single", data: toBotRow(bot), schema: botSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runBotRemoveCommand(
  id: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<RevokeRow>> {
  const client = await connectBots(options);
  try {
    await asCommandError(() => client.deleteBot(id));
    return { type: "single", data: { id, status: "removed" }, schema: revokeSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export function createBotCommand(): Command {
  const bot = new Command("bot").description("Manage the Bots and the Bot's autonomy grants");
  addJsonAndDaemonHostOptions(bot.command("ls").description("List the Bots")).action(
    withOutput(runBotListCommand),
  );
  addJsonAndDaemonHostOptions(
    bot
      .command("add")
      .description("Add a Bot with its own directory and memory")
      .requiredOption("--name <name>", "The Bot's name")
      .option("--icon <emoji>", "One emoji")
      .option("--specialty <text>", "What the Bot is for")
      .option("--provider <id>", "Provider the Bot runs on (claude, codex, ...)")
      .option("--model <id>", "Model of that provider")
      .option("--thinking <id>", "Thinking level of that model")
      .option(
        "--project <path>",
        "A project the Bot looks after (repeatable)",
        collectMultiple,
        [],
      ),
  ).action(withOutput(runBotAddCommand));
  addJsonAndDaemonHostOptions(
    bot
      .command("edit")
      .description("Change a Bot; use none to clear the icon, provider or model")
      .argument("<id>", "Bot ID")
      .option("--name <name>", "New name")
      .option("--icon <emoji|none>", "New icon")
      .option("--specialty <text>", "New specialty")
      .option("--provider <id|none>", "New provider")
      .option("--model <id|none>", "New model")
      .option("--thinking <id|none>", "New thinking level")
      .option(
        "--project <path>",
        "Set the projects the Bot looks after (repeatable, replaces the list)",
        collectMultiple,
        [],
      )
      .option("--clear-projects", "Look after no project"),
  ).action(withOutput(runBotEditCommand));
  addJsonAndDaemonHostOptions(
    bot
      .command("rm")
      .description("Remove a Bot; its directory and memory stay on disk")
      .argument("<id>", "Bot ID"),
  ).action(withOutput(runBotRemoveCommand));
  bot.addCommand(createBotTaskCommand());
  const autonomy = bot.command("autonomy").description("List and revoke autonomy grants");
  addJsonAndDaemonHostOptions(
    autonomy.command("ls").description("List active autonomy grants"),
  ).action(withOutput(runListCommand));
  addJsonAndDaemonHostOptions(
    autonomy
      .command("revoke")
      .description("Revoke an autonomy grant; takes effect on the Bot's next call")
      .argument("<id>", "Grant ID"),
  ).action(withOutput(runRevokeCommand));
  return bot;
}
