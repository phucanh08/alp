/* eslint-disable preserve-caught-error, unicorn/no-useless-spread -- ported from the UtraCode plugin; kept structurally identical so the two stay easy to diff */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { parse, type Expression } from "acorn";
import { z } from "zod";
import { bundledWorkflowScripts as bundledScripts } from "../bundled.gen.js";

const suffix = ".workflow.js";
const maxSourceBytes = 128 * 1024;
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function readScript(path: string) {
  if (!path.endsWith(suffix)) throw new Error(`Tệp script phải có đuôi ${suffix}.`);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Script phải là tệp thông thường.");
    const buffer = Buffer.alloc(maxSourceBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) return buffer.toString("utf8", 0, offset);
      offset += bytesRead;
    }
    throw new Error(`Script vượt giới hạn ${maxSourceBytes / 1024} KiB.`);
  } finally {
    await file.close();
  }
}

export async function loadWorkflow(
  cwd: string,
  input: { name?: string; scriptPath?: string },
  scripts: {
    /** `<id>.workflow.js` in the project layer (`.alp/workflows` at the project root). */
    project?: (id: string) => Promise<string | undefined>;
    /** The host override. */
    custom?: (id: string) => Promise<string | undefined>;
  } = {},
) {
  if (input.scriptPath) return prepareWorkflow(await readScript(resolve(cwd, input.scriptPath)));

  const name = input.name ?? "";
  const prefix = "utracode:";
  const explicitBundle = name.startsWith(prefix);
  const id = explicitBundle ? name.slice(prefix.length) : name;
  if (!slug.test(id)) throw new Error("Tên workflow phải là slug, có thể kèm tiền tố utracode:.");

  if (!explicitBundle) {
    const project = await scripts.project?.(id);
    if (project !== undefined) return prepareWorkflow(project);
  }
  // Bản tuỳ chỉnh trên host đứng sau project và trước bản đi kèm plugin.
  const custom = await scripts.custom?.(id);
  if (custom !== undefined) return prepareWorkflow(custom);
  const bundled = (bundledScripts as Record<string, string>)[id];
  if (!Object.hasOwn(bundledScripts, id) || bundled === undefined) {
    throw new Error(`Không tìm thấy workflow "${name}".`);
  }
  return prepareWorkflow(bundled);
}

const metaSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1),
  phases: z.array(
    z.strictObject({
      title: z.string().trim().min(1),
      detail: z.string().optional(),
    }),
  ),
});

function readLiteral(node: Expression): unknown {
  if (
    node.type === "Literal" &&
    (node.value === null || ["string", "number", "boolean"].includes(typeof node.value))
  ) {
    return node.value;
  }
  if (node.type === "ArrayExpression") {
    return node.elements.map((element) => {
      if (!element || element.type === "SpreadElement")
        throw new Error("meta phải là literal thuần.");
      return readLiteral(element);
    });
  }
  if (node.type === "ObjectExpression") {
    const result: Record<string, unknown> = Object.create(null);
    for (const property of node.properties) {
      if (
        property.type !== "Property" ||
        property.computed ||
        property.method ||
        property.shorthand ||
        property.kind !== "init"
      ) {
        throw new Error("meta phải là literal thuần.");
      }
      const key =
        property.key.type === "Identifier" ? property.key.name : readLiteral(property.key);
      if (typeof key !== "string" || Object.hasOwn(result, key))
        throw new Error("Khóa meta phải là chuỗi duy nhất.");
      result[key] = readLiteral(property.value as Expression);
    }
    return result;
  }
  throw new Error("meta phải là literal thuần.");
}

export function prepareWorkflow(source: string) {
  const program = parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowReturnOutsideFunction: true,
  });
  const statement = program.body[0];
  if (
    statement?.type !== "ExportNamedDeclaration" ||
    statement.declaration?.type !== "VariableDeclaration"
  ) {
    throw new Error("Đặt export const meta ở câu lệnh đầu tiên của script.");
  }
  const declaration = statement.declaration;
  const [binding] = declaration.declarations;
  if (
    declaration.kind !== "const" ||
    declaration.declarations.length !== 1 ||
    binding.id.type !== "Identifier" ||
    binding.id.name !== "meta" ||
    !binding.init
  ) {
    throw new Error("Script cần khai báo export const meta với một literal.");
  }
  const meta = metaSchema.parse(readLiteral(binding.init));

  // Duyệt cây cú pháp để chặn import() cả trong hàm lồng nhau.
  const pending: unknown[] = [...program.body.slice(1)];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    const type = (node as { type?: string }).type;
    if (type?.startsWith("Import") || type?.startsWith("Export") || type === "MetaProperty") {
      throw new Error("Script không hỗ trợ import, export khác hoặc import.meta.");
    }
    pending.push(...Object.values(node));
  }
  // Giữ vị trí dòng của mã gốc trong stack.
  const exportPrefix = source.slice(statement.start, declaration.start).replace(/[^\r\n]/g, " ");
  return {
    meta,
    source: source.slice(0, statement.start) + exportPrefix + source.slice(declaration.start),
  };
}

export type WorkflowScript = ReturnType<typeof prepareWorkflow>;
