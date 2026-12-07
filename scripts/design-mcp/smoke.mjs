// Drives server.mjs through a real MCP stdio client: initialize, tools/list, tools/call.
//   node scripts/design-mcp/smoke.mjs [design-id]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const id = process.argv[2] ?? "approval-gates";
const client = new Client({ name: "alp-design-smoke", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [path.join(here, "server.mjs")] }),
);

const info = client.getServerVersion();
console.log(
  "initialize:",
  JSON.stringify({ server: info, capabilities: client.getServerCapabilities() }),
);
const { tools } = await client.listTools();
console.log("tools/list:", tools.map((t) => t.name).join(", "));
const call = async (name, args) => {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(`${name}: ${res.content[0].text}`);
  return JSON.parse(res.content[0].text);
};
const list = await call("design_list", { query: id, limit: 5 });
console.log(
  "design_list:",
  JSON.stringify({
    upstream: list.upstream,
    total: list.total,
    ids: list.designs.map((d) => d.id),
  }),
);
const got = await call("design_get", { id });
console.log("design_get:");
console.log(JSON.stringify(got, null, 2));
const missing = await client.callTool({ name: "design_get", arguments: { id: "nope" } });
console.log("design_get(nope).isError:", missing.isError);
await client.close();
