// alp-design: read-only stdio MCP server over a pinned TavrixUI catalog snapshot.
// Tools: design_list, design_get. Every response carries the upstream repo and revision.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
const { upstream, designs } = JSON.parse(readFileSync(path.join(here, "catalog.json"), "utf8"));

const json = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
const fail = (text) => ({ isError: true, content: [{ type: "text", text }] });

const server = new McpServer({ name: "alp-design", version: "1.0.0" });

server.registerTool(
  "design_list",
  {
    description:
      "List designs in the pinned TavrixUI catalog. Filter by section, access or a text query. Read-only.",
    inputSchema: {
      section: z.enum(["components", "screens", "blocks", "illustrations", "motion"]).optional(),
      access: z.enum(["free", "pro"]).optional(),
      query: z.string().optional().describe("Case-insensitive match on id, name and description"),
      limit: z.number().int().min(1).max(500).optional().describe("Default 100"),
    },
  },
  (filters) => {
    const { query, limit } = filters;
    const needle = query?.toLowerCase();
    const matches = designs.filter(
      (d) =>
        (!filters.section || d.section === filters.section) &&
        (!filters.access || d.access === filters.access) &&
        (!needle || `${d.id} ${d.name} ${d.description}`.toLowerCase().includes(needle)),
    );
    return json({
      upstream,
      total: matches.length,
      designs: matches
        .slice(0, limit ?? 100)
        .map(({ id, name, section, access, status, description }) => ({
          id,
          name,
          section,
          access,
          status,
          description,
        })),
    });
  },
);

server.registerTool(
  "design_get",
  {
    description:
      "Get one design: description, usage, props, keyboard, accessibility, motion, responsive notes, upstream source path and revision. Read-only; component source is not included.",
    inputSchema: {
      id: z.string().describe("Design id from design_list, e.g. approval-gates"),
      section: z
        .enum(["components", "screens", "blocks", "illustrations", "motion"])
        .optional()
        .describe("Only needed when an id exists in more than one section"),
    },
  },
  ({ id, section }) => {
    const matches = designs.filter((d) => d.id === id && (!section || d.section === section));
    if (matches.length === 0) return fail(`No design "${id}". Call design_list to browse.`);
    if (matches.length > 1) {
      return fail(
        `"${id}" exists in sections: ${matches.map((d) => d.section).join(", ")}. Pass section.`,
      );
    }
    return json({ upstream, design: matches[0] });
  },
);

await server.connect(new StdioServerTransport());
