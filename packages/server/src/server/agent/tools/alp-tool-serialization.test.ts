import { expect, test } from "vitest";
import { z } from "zod";
import {
  addModelVisibleStructuredContent,
  serializeAlpToolOutputSchema,
} from "./alp-tool-serialization.js";
import { BUILTIN_TOOL_METADATA } from "./tool-metadata.js";
import type { AlpToolDefinition } from "./types.js";

function createTool(outputSchema?: AlpToolDefinition["outputSchema"]): AlpToolDefinition {
  return {
    name: "sample_tool",
    description: "Sample tool",
    ...BUILTIN_TOOL_METADATA.list_profiles,
    outputSchema,
    handler: async () => ({ content: [] }),
  };
}

test("emits compact JSON without duplicate *_ids= header lines", () => {
  const result = addModelVisibleStructuredContent({
    content: [],
    structuredContent: {
      providers: [
        { id: "claude", label: "Claude" },
        { id: "zai", label: "ZAI" },
      ],
      totalCount: 2,
      hasMore: false,
    },
  });

  expect(result.content).toHaveLength(1);
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  expect(text).not.toContain("_ids=");
  expect(text).toContain("providers_count=2");
  expect(text).toContain(
    '{"providers":[{"id":"claude","label":"Claude"},{"id":"zai","label":"ZAI"}],"totalCount":2,"hasMore":false}',
  );
});

test("serializes outputSchema to draft-2020-12 JSON Schema when present and undefined when absent", () => {
  expect(serializeAlpToolOutputSchema(createTool(undefined))).toBeUndefined();

  const serialized = serializeAlpToolOutputSchema(
    createTool({
      profiles: z.array(z.object({ id: z.string(), name: z.string() })),
      total: z.number().optional(),
    }),
  );

  expect(serialized).toMatchObject({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      profiles: {
        type: "array",
      },
      total: {
        type: "number",
      },
    },
    required: ["profiles"],
  });
});
