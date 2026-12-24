// The identity list in the Bot's `MEMORY.md` is shared with the daemon (`bot-identity.ts` in the
// protocol package), which reads and writes the same lines for `alp bot`.
export {
  BOT_MEMORY_FILE,
  BOT_PROJECTS_DIRECTORY,
  BOT_PROJECT_MEMORY_DIRECTORY,
  applyBotProfileToMemory,
  botMemoryPath,
  buildBotMemoryTemplate,
  parseBotMemory,
  type BotMemoryLayout,
  type BotMemoryProfile,
} from "@alp/protocol/bot-identity";
