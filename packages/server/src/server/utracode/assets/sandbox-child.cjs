"use strict";

const vm = require("node:vm");
const maxMessageBytes = 128 * 1024;

function send(message) {
  if (process.connected) process.send(message, () => {});
}

function fail(error) {
  const stack = error instanceof Error ? error.stack : String(error);
  send({ op: "error", error: (stack ?? String(error)).split("\n").slice(0, 6).join("\n").slice(0, 1600) });
}

// The bridge accepts a primitive and returns a primitive. No host objects,
// exceptions, promises or callbacks are visible to workflow code.
function bridge(json) {
  try {
    if (typeof json !== "string" || Buffer.byteLength(json) > maxMessageBytes || !process.connected) return false;
    send(JSON.parse(json));
    return true;
  } catch {
    return false;
  }
}

function installApi() {
  const post = globalThis.__bridge;
  const args = JSON.parse(globalThis.__args);
  const enabledProviders = Object.freeze(JSON.parse(globalThis.__enabledProviders));
  delete globalThis.__bridge;
  delete globalThis.__args;
  delete globalThis.__enabledProviders;

  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const safeSend = (message) => post(stringify(message));
  let nextId = 0;
  let spent = 0;
  let maxTokens = 0;
  let warned = false;
  let logCount = 0;
  const pending = new Map();
  // Bước lỗi (agent() trả null, thunk/stage của parallel/pipeline ném lỗi). Runner ghi vào kết quả run
  // để script không thể báo thành công khi có bước lỗi mà không để lại dấu vết.
  const failedSteps = [];
  let currentPhase = "";
  const recordFailure = (step, reason) => {
    failedSteps.push({ step: String(step).slice(0, 120), reason: String(reason).slice(0, 200) });
  };
  const stepName = (prompt, opts) => {
    const o = opts && typeof opts === "object" ? opts : {};
    return o.label || o.phase || (typeof prompt === "string" ? prompt.replace(/\s+/g, " ").slice(0, 60) : "") || o.agentType || "agent";
  };
  const note = (op, value, limit) => {
    if (logCount++ < 64) safeSend({ op, text: String(value).slice(0, limit) });
  };
  const log = (msg) => note("log", msg, 500);
  const phase = (title) => { currentPhase = String(title).slice(0, 120); note("phase", title, 120); };
  const callAgent = async (prompt, opts = {}) => {
    if (pending.size >= 50) {
      if (!warned) log("Đã đạt giới hạn 50 yêu cầu agent đang chờ.");
      warned = true;
      return null;
    }
    const id = ++nextId;
    try {
      if (!safeSend({ op: "agent", id, prompt, opts })) {
        log("Đầu vào agent vượt giới hạn IPC.");
        return null;
      }
      return await new Promise((resolve) => pending.set(id, resolve));
    } catch {
      log("Đầu vào agent phải tuần tự hóa được thành JSON.");
      return null;
    }
  };
  const agent = async (prompt, opts = {}) => {
    // Chụp giai đoạn lúc bước bắt đầu: script có thể gọi phase() khác trong lúc chờ.
    const startPhase = (opts && typeof opts === "object" && opts.phase) || currentPhase;
    const value = await callAgent(prompt, opts);
    if (value === null || value === undefined) {
      recordFailure(stepName(prompt, opts) + (startPhase ? ` (giai đoạn ${startPhase})` : ""), "agent() trả null");
    }
    return value;
  };
  // Thông báo lỗi không bao giờ được ném: thunk có thể ném object không có prototype hoặc có toString lỗi.
  const errorText = (error) => {
    try {
      return String(error?.message ?? error);
    } catch {
      return "lỗi không đọc được";
    }
  };
  // Mỗi kết quả null (hay ngoại lệ) của một thunk/stage tự ghi đúng một bản ghi parallel[i]/pipeline[i].
  // Có thể trùng với bản ghi agent() lỗi bên trong thunk, nhưng không bao giờ mất bản ghi.
  const group = async (kind, source, work) => {
    const startPhase = currentPhase;
    const where = startPhase ? ` (giai đoạn ${startPhase})` : "";
    // Như Array.prototype.map: bỏ qua vị trí trống của mảng thưa, giữ nguyên chỉ số.
    return Promise.all(Array.prototype.map.call(source, async (entry, index) => {
      try {
        const value = await work(entry, index);
        if (value === null || value === undefined) {
          recordFailure(`${kind}[${index}]${where}`, `${kind} trả null`);
        }
        return value;
      } catch (error) {
        recordFailure(`${kind}[${index}]${where}`, errorText(error));
        return null;
      }
    }));
  };
  const parallel = (thunks) => group("parallel", thunks, (thunk) => thunk());
  const pipeline = (items, ...stages) => group("pipeline", items, async (item, index) => {
    let previous = item;
    for (const stage of stages) previous = await stage(previous, item, index);
    return previous;
  });

  const nondeterministic = () => { throw new Error("Workflow cần giá trị xác định. Hãy truyền giá trị qua args."); };
  const OriginalDate = Date;
  const DeterministicDate = new Proxy(OriginalDate, {
    apply: nondeterministic,
    construct(target, params, newTarget) {
      if (!params.length) return nondeterministic();
      return Reflect.construct(target, params, newTarget);
    },
  });
  Object.defineProperty(OriginalDate, "now", { value: nondeterministic });
  Object.defineProperty(OriginalDate.prototype, "constructor", { value: DeterministicDate });
  Object.defineProperty(Math, "random", { value: nondeterministic });

  // Có bước lỗi thì kết quả không được coi là thành công: thêm failedSteps và hạ status.
  // Chỉ đổi status khi script báo thành công ("done") hoặc không khai status; mọi status khác
  // (failed, partial, needs_decision, no_review, kết quả riêng của script...) giữ nguyên.
  const withFailedSteps = (returned) => {
    if (!failedSteps.length) return returned;
    // Kết quả không phải object (null, chuỗi, mảng) giữ nguyên để không đổi hợp đồng của script tự viết;
    // runner vẫn báo các bước lỗi qua tin hoàn thành (op "failed_steps").
    const isObject = returned !== null && typeof returned === "object" && !Array.isArray(returned);
    if (!isObject) return returned;
    // Chuẩn hoá qua JSON trước khi spread để giữ đúng giá trị tuần tự hóa (Date, toJSON...) như khi không có bước lỗi.
    // toJSON trả undefined thì kết quả tuần tự hóa là null, giống khi không có bước lỗi.
    const json = stringify(returned);
    const plain = json === undefined ? null : parse(json);
    if (plain === null || typeof plain !== "object" || Array.isArray(plain)) return plain;
    return { ...plain, status: plain.status === undefined || plain.status === "done" ? "partial" : plain.status, failedSteps };
  };

  const complete = async (run) => {
    try {
      const returned = (await run()) ?? null;
      const value = withFailedSteps(returned);
      // Kết quả giữ đủ mọi bản ghi; tin IPC bị giới hạn kích thước nên chỉ gửi tối đa 200 bản đầu kèm tổng số.
      if (failedSteps.length) safeSend({ op: "failed_steps", steps: failedSteps.slice(0, 200), total: failedSteps.length });
      const json = stringify(value) ?? "null";
      let count = 0;
      for (let offset = 0; offset < json.length;) {
        let end = Math.min(offset + 16 * 1024, json.length);
        // Giữ cặp surrogate trong cùng chunk để runner đếm đúng byte UTF-8.
        const last = json.charCodeAt(end - 1);
        if (end < json.length && last >= 0xd800 && last <= 0xdbff) end--;
        if (!safeSend({ op: "done_chunk", index: count++, text: json.slice(offset, end) })) {
          throw new Error("Không gửi được chunk kết quả qua IPC.");
        }
        offset = end;
      }
      safeSend({ op: "done_end", count });
    } catch (error) {
      const stack = typeof error?.stack === "string" ? error.stack : String(error);
      safeSend({ op: "error", error: stack.split("\n").slice(0, 6).join("\n").slice(0, 1600) });
    }
  };

  Object.assign(globalThis, {
    args, enabledProviders, agent, parallel, pipeline, phase, log, Date: DeterministicDate,
    budget: Object.freeze({
      spent: () => spent,
      remaining: () => Math.max(0, maxTokens - spent),
    }),
    __complete: complete,
  });
  return (json) => {
    const message = parse(json);
    spent = message.spent;
    maxTokens = message.maxTokens;
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message.value);
    }
  };
}

process.on("disconnect", () => process.exit(0));
process.once("message", ({ source, args, maxTokens, enabledProviders }) => {
  try {
    const context = vm.createContext(Object.assign(Object.create(null), {
      __bridge: bridge,
      __args: JSON.stringify(args),
      __enabledProviders: JSON.stringify(Array.isArray(enabledProviders) ? enabledProviders : ["codex", "claude"]),
    }), { codeGeneration: { strings: false, wasm: false } });
    const receive = vm.runInContext(`(${installApi.toString()})()`, context);
    receive(JSON.stringify({ spent: 0, maxTokens }));

    process.on("message", (message) => {
      if (message.op === "result") receive(JSON.stringify(message));
    });
    vm.runInContext(
      `__complete((delete globalThis.__complete, async () => { "use strict";\n${source}\n}));`,
      context,
      { filename: "workflow.js", lineOffset: -1 },
    );
  } catch (error) {
    fail(error);
  }
});
