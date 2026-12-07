import { Command } from "commander";
import type { BotAutonomyGrant } from "@alp/protocol/bot-autonomy";
import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  ListResult,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";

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

export function createBotCommand(): Command {
  const bot = new Command("bot").description("Manage the Bot's autonomy grants");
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
