export const meta = {
  name: "Tối ưu metric theo vòng",
  description: "Vòng tối ưu một metric đo được trên nhánh riêng: preflight (cây sạch, không ở main, baseline + guard) → mỗi vòng implementer đề xuất MỘT thay đổi nguyên tử trong scope → agent đo → guard → keep (agent khác đo lại rồi commit) hoặc discard (git restore scope). Ghi log từng vòng, không lặp thay đổi đã thử. Dừng khi đủ N vòng, 10 discard liên tiếp hoặc hết ngân sách; hết perRun thì trả continue để resume.",
  phases: [
    { title: "Preflight", detail: "Cây sạch, nhánh, baseline (đo hai lần), guard, log" },
    { title: "Vòng tối ưu", detail: "đề xuất → đo → guard → keep (đo lại + commit) / discard (restore)" },
  ],
};

// args: { metricCommand, direction: "lower"|"higher", scope (chuỗi hoặc mảng path/glob), iterations,
//         guardCommand?, perRun? (mặc định 5, tối đa 8), minDelta? (mặc định 0), logPath?, branch?, decisions?, implementer?, verifier? }
// - Sandbox không chạy shell: mọi lệnh đo, guard, git chạy qua agent() có Bash và trả OUTPUT THÔ cùng con số theo schema.
//   Script không tin con số đứng một mình: số phải xuất hiện trong output thô, vòng keep phải được agent khác đo lại.
// - Log: một file TSV (schema trong implementer/references/optimize-loop.md). Mặc định nằm trong .git/utracode-optimize/<nhánh>.tsv:
//   ngoài working tree nên không làm bẩn cây, không bị git restore, mỗi nhánh một file. Mỗi vòng agent commit/restore ghi đúng một dòng.
// - perRun: số vòng MỚI mỗi run (vòng đã có cache khi resume không tính; nhận biết bằng budget.spent() không đổi, nên mỗi bước thật phải tốn token).
//   Hết perRun mà còn vòng → { status: "continue" }; chạy tiếp bằng resumeFromRunId + cùng args (các bước đã xong dùng cache).
// - Cần quyết định → { status: "needs_decision", questions } (id "opt-*"); chạy tiếp bằng resumeFromRunId + args.decisions.
//   Preflight bị cache khi resume: sau no_run hoặc opt-guard hãy chạy MỚI (không resume) vì trạng thái cây/guard đã đổi.
// Giới hạn run: 50 agent (mỗi vòng ≤5, preflight 1), 30 phút (hết giờ thì run lỗi nhưng commit và các bước xong còn nguyên; resume được).

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const bool = { type: "boolean" };
const number = { type: "number" };
const strings = { type: "array", items: string };

const runSchema = object({ ran: bool, exitCode: number, output: string, value: number });
const preflightSchema = object({
  head: string,
  branch: string,
  branchCreated: bool,
  dirtyPaths: strings,
  unmerged: bool,
  dirtyAfter: strings,
  logPath: string,
  logInsideTree: bool,
  priorLog: string,
  metricRuns: { type: "array", items: runSchema },
  guard: object({ ran: bool, exitCode: number, output: string }),
  reason: string,
});
const proposalSchema = object({
  status: { type: "string", enum: ["changed", "no_idea", "blocked", "failed"] },
  description: string,
  hypothesis: string,
  files: strings,
  question: string,
});
const measureSchema = object({ head: string, dirtyPaths: strings, ...runSchema.properties });
const guardSchema = object({ ran: bool, exitCode: number, output: string });
const remeasureSchema = object({ head: string, ...runSchema.properties });
const keepSchema = object({ sha: string, branch: string, message: string, treeClean: bool, logAppended: bool, failure: string });
const discardSchema = object({ restored: bool, head: string, dirtyPaths: strings, logAppended: bool, failure: string });

const sha40 = /^[0-9a-f]{40}$/;
const maxDiscards = 10;
const protectedBranch = /^(main|master)$/;
const logColumns = ["round", "decision", "metric", "baseline", "delta", "guard", "remeasure", "commit", "files", "change", "reason"];

// ---- args ----
const metricCommand = args?.metricCommand;
if (typeof metricCommand !== "string" || !metricCommand.trim() || metricCommand.length > 1000) throw new Error("args.metricCommand bắt buộc: lệnh đo in ra con số metric.");
const direction = args?.direction;
if (direction !== "lower" && direction !== "higher") throw new Error('args.direction phải là "lower" hoặc "higher" (hướng tốt hơn).');
const guardCommand = args?.guardCommand;
if (guardCommand !== undefined && (typeof guardCommand !== "string" || !guardCommand.trim() || guardCommand.length > 1000)) throw new Error("args.guardCommand phải là chuỗi lệnh không rỗng.");
const safePath = /^[A-Za-z0-9_.@+\-\/*?\[\]{}]+$/;
const scopeArg = args?.scope;
const scope = (Array.isArray(scopeArg) ? scopeArg : [scopeArg]).map((entry) => (typeof entry === "string" ? entry.trim().replace(/^\.\//, "") : entry));
if (!scope.length || scope.length > 20 || scope.some((entry) => typeof entry !== "string" || !entry || !safePath.test(entry) || entry.startsWith("-") || entry.startsWith("/") || entry.includes(".."))) {
  throw new Error("args.scope bắt buộc: path hoặc glob tương đối (chuỗi hoặc mảng ≤20), không có .., không bắt đầu bằng - hoặc /.");
}
const iterations = args?.iterations;
if (!Number.isInteger(iterations) || iterations < 1 || iterations > 100) throw new Error("args.iterations phải là số nguyên 1..100.");
const perRun = args?.perRun ?? 5;
if (!Number.isInteger(perRun) || perRun < 1 || perRun > 8) throw new Error("args.perRun phải là số nguyên 1..8 (mỗi vòng ≤5 agent, run tối đa 50 agent).");
const minDelta = args?.minDelta ?? 0;
if (typeof minDelta !== "number" || !Number.isFinite(minDelta) || minDelta < 0) throw new Error("args.minDelta phải là số ≥ 0 (ngưỡng nhiễu).");
const logPathArg = args?.logPath;
if (logPathArg !== undefined && (typeof logPathArg !== "string" || !safePath.test(logPathArg) || logPathArg.startsWith("-") || logPathArg.includes(".."))) throw new Error("args.logPath phải là đường dẫn an toàn (không có .., không bắt đầu bằng -).");
const branchArg = args?.branch;
if (branchArg !== undefined && (typeof branchArg !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(branchArg) || branchArg.includes("..") || protectedBranch.test(branchArg))) {
  throw new Error("args.branch phải là tên nhánh hợp lệ và không phải main/master.");
}
const decisions = args?.decisions;
if (decisions !== undefined && (typeof decisions !== "object" || decisions === null || Array.isArray(decisions))) throw new Error("args.decisions phải là object { <id câu hỏi>: <câu trả lời> }.");
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const implementer = args?.implementer;
const verifier = args?.verifier;
// Chỉ chặn trùng provider khi còn ≥2 provider bật; còn một thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && explicitProvider(implementer) && explicitProvider(implementer) === explicitProvider(verifier)) throw new Error("Chọn provider khác implementer cho verifier.");
const select = (selection) => ({ provider: selection?.provider, model: selection?.model, effort: selection?.effort });

// ---- helpers ----
const needsDecision = (questions, context) => ({ status: "needs_decision", questions, context });
const decisionEntries = Object.entries(decisions ?? {}).filter(([id]) => id.startsWith("opt-"));
// Id câu hỏi theo vòng có hậu tố -r<N> (opt-boundary-r3): quyết định chỉ vào prompt từ vòng N trở đi, nên prompt các vòng trước không đổi và vẫn trúng cache khi resume.
const decisionsFor = (round) => {
  const applicable = decisionEntries.filter(([id]) => {
    const at = Number(id.match(/-r(\d+)$/)?.[1]);
    return Number.isInteger(at) && round >= at;
  });
  return applicable.length
    ? `\nQuyết định của người dùng (đã trả lời cho lần chạy trước):\n${applicable.map(([id, answer]) => `- ${id}: ${String(answer)}`).join("\n")}`
    : "";
};
const scopeText = scope.join(" ");
const globToRegex = (glob) => new RegExp("^" + glob.replace(/[.+^${}()|\\\[\]]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*") + "$");
const inScope = (path) => {
  const clean = path.replace(/^"|"$/g, "").replace(/^\.\//, "");
  return scope.some((entry) => {
    const base = entry.replace(/\/+$/, "");
    return clean === base || clean.startsWith(base + "/") || globToRegex(base).test(clean) || globToRegex(base + "/**").test(clean);
  });
};
const better = (value, reference) => (direction === "lower" ? reference - value : value - reference);
const round2 = (value) => Math.round(value * 1e6) / 1e6;
const numbersIn = (text) => {
  const found = [];
  for (const match of String(text).matchAll(/-?\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?|-?\d+,\d+/gi)) {
    found.push(Number(match[0].replace(/,/g, "")), Number(match[0].replace(",", ".")));
  }
  return found.filter(Number.isFinite);
};
// Con số agent báo phải xuất hiện trong output thô: chặn số bịa hoặc lệch dòng.
const valueInOutput = (value, output) => numbersIn(output).some((n) => Math.abs(n - value) <= 1e-9 * Math.max(1, Math.abs(value)));
const measured = (m) => Boolean(m) && m.ran === true && m.exitCode === 0 && Number.isFinite(m.value) && valueInOutput(m.value, m.output);
const clip = (text, max = 160) => String(text ?? "").replace(/[\t\r\n]+/g, " ").trim().slice(0, max);
const tail = (text, max = 1500) => String(text ?? "").slice(-max);
const normalize = (text) => String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const logRow = (row) => logColumns.map((column) => clip(row[column], column === "change" || column === "reason" ? 240 : 120)).join("\t");
const logTable = (rows) => rows.map((row) => `- vòng ${row.round}: ${row.decision} | ${row.change || "(không có thay đổi)"} | files: ${row.files || "-"} | metric ${row.metric} (baseline ${row.baseline}, Δ ${row.delta}) | guard ${row.guard} | ${row.reason}`).join("\n");
const sampleFields = (run) => ({ command: metricCommand, ran: run.ran, exitCode: run.exitCode, value: run.value, output: tail(run.output) });

// ---- Preflight ----
phase("Preflight");
const guardPart = guardCommand ? `Chạy guard một lần: ${guardCommand} → guard.ran, guard.exitCode, guard.output (đuôi output thô).` : "Không có guard: guard.ran=false, exitCode=0, output rỗng.";
const pre = await agent(
  `Preflight cho vòng tối ưu metric. Bạn được chạy lệnh (Bash) nhưng KHÔNG sửa tệp tracked, không commit.\n` +
  `1. head = git rev-parse HEAD (40 ký tự); branch = git branch --show-current (rỗng nếu detached); dirtyPaths = đường dẫn trong git status --porcelain -uall (kể cả untracked); unmerged = git ls-files --unmerged có kết quả hoặc đang merge/rebase dở.\n` +
  (branchArg
    ? `2. args.branch = "${branchArg}": CHỈ khi dirtyPaths rỗng và branch là main/master hoặc detached thì chạy git switch -c "${branchArg}" (nhánh đã tồn tại thì git switch), rồi đọc lại head và branch; branchCreated = true khi đã chuyển. Còn lại không đổi nhánh (branchCreated=false).\n`
    : `2. Không đổi nhánh (branchCreated=false).\n`) +
  `3. logPath: ${logPathArg ? `"${logPathArg}"` : `đường dẫn tuyệt đối của git rev-parse --git-path utracode-optimize/<tên nhánh, thay / bằng -> .tsv (ngoài working tree)`}. ` +
  `logInsideTree = true nếu file đó nằm trong working tree (git rev-parse --show-toplevel) và không bị git check-ignore. Không tạo, không ghi file log (agent commit/restore sẽ ghi). priorLog = nội dung file nếu đã có (tối đa 4000 ký tự cuối), rỗng nếu chưa có.\n` +
  `4. Chạy lệnh đo ĐÚNG HAI LẦN, tuần tự, trên cây hiện tại: ${metricCommand}\n` +
  `   metricRuns = hai phần tử { ran, exitCode, output (đuôi output thô, không rút gọn thành "ok"), value }. value là con số metric lệnh in ra, đúng như in (đơn vị không đổi); nếu lệnh in nhiều số, chọn số của dòng kết quả chính. Không tự tính, không làm tròn.\n` +
  `5. ${guardPart}\n` +
  `6. Sau bước 4–5 chạy lại git status --porcelain -uall: dirtyAfter = các đường dẫn còn lại (lệnh đo hoặc guard có thể sinh tệp không bị ignore).\n` +
  `Che secret thành <REDACTED>. reason: điều bất thường (rỗng nếu không).`,
  { agentType: "explorer", label: "Preflight", phase: "Preflight", schema: preflightSchema },
);
if (!pre) return needsDecision([{ id: "opt-retry", question: "Bước preflight lỗi hoặc không trả đúng schema. Chạy lại (chạy mới, không resume)?" }], { step: "preflight" });
const noRun = (reason) => ({ status: "no_run", reason, preflight: { branch: pre.branch, head: pre.head, dirtyPaths: pre.dirtyPaths, metricRuns: pre.metricRuns.map(sampleFields), guard: pre.guard } });
if (!sha40.test(pre.head)) return noRun(`Không đọc được HEAD (${pre.reason || "SHA không hợp lệ"}).`);
if (pre.unmerged) return noRun("Đang merge/rebase dở hoặc có path unmerged.");
if (pre.dirtyPaths.length) return noRun(`Working tree chưa sạch (${pre.dirtyPaths.slice(0, 8).join(", ")}). Commit hoặc dọn rồi chạy mới; vòng tối ưu dùng git restore nên không chạy trên cây bẩn.`);
if (!pre.branch || protectedBranch.test(pre.branch)) return noRun(`Đang ở ${pre.branch ? `nhánh ${pre.branch}` : "detached HEAD"}: chạy trên nhánh riêng. Tạo nhánh/worktree trước hoặc truyền args.branch để agent tạo nhánh.`);
if (pre.dirtyAfter.length) return noRun(`Lệnh đo hoặc guard làm bẩn cây (${pre.dirtyAfter.slice(0, 8).join(", ")}): thêm các artifact vào .gitignore hoặc chỉnh lệnh để không ghi vào cây, rồi chạy mới.`);
if (pre.logInsideTree) return noRun(`args.logPath (${pre.logPath}) nằm trong working tree và không bị ignore: log sẽ làm cây bẩn. Bỏ args.logPath (mặc định nằm trong .git) hoặc đặt ngoài cây.`);
if (pre.metricRuns.length < 2 || !pre.metricRuns.slice(0, 2).every(measured)) {
  return noRun(`Lệnh đo không chạy được hoặc không cho con số khớp output thô: ${pre.metricRuns.map((run) => `exit ${run.exitCode}, value ${run.value}`).join("; ") || "không có lần đo nào"}.`);
}
const [first, second] = pre.metricRuns;
const noise = Math.abs(first.value - second.value);
if (noise > minDelta) {
  return needsDecision(
    [{ id: "opt-noisy", question: `Lệnh đo không ổn định: hai lần đo baseline lệch ${round2(noise)} (${first.value} và ${second.value}) > minDelta ${minDelta}. Đặt args.minDelta ≥ ${round2(noise)}, đổi lệnh đo cho tất định, hay dừng? (resume được: đổi minDelta không đổi preflight.)` }],
    { step: "preflight", noise, runs: pre.metricRuns.map(sampleFields) },
  );
}
if (guardCommand && !(pre.guard.ran && pre.guard.exitCode === 0)) {
  return needsDecision(
    [{ id: "opt-guard", question: `Guard đỏ ngay ở baseline (exit ${pre.guard.exitCode}). Sửa guard hoặc baseline rồi chạy MỚI (không resume), hay bỏ guard?` }],
    { step: "preflight", guard: { command: guardCommand, exitCode: pre.guard.exitCode, output: tail(pre.guard.output) } },
  );
}

const initial = { value: first.value, output: tail(first.output), runs: pre.metricRuns.slice(0, 2).map(sampleFields), head: pre.head, branch: pre.branch };
const logPath = pre.logPath;
let baseline = first.value;
let currentHead = pre.head;
const rows = [];
const kept = [];
const keptFiles = new Set();
let consecutiveDiscards = 0;
let freshRounds = 0;
let roundCost = 0;
let verifierProvider;
let remeasureSameProvider = false;
const logGaps = [];
let implementerProviderUsed;
let implementerModelUsed;

const finish = (status, outcome, stoppedBecause, extra = {}) => ({
  status,
  outcome,
  candidate: { sha: currentHead, base: initial.head, branch: pre.branch },
  scope: { changedFiles: [...keptFiles], range: `${initial.head}..${currentHead}`, rounds: rows.length, freshRounds },
  verification: {
    metric: { command: metricCommand, direction, minDelta, guardCommand: guardCommand ?? null },
    baselineInitial: { value: initial.value, rawOutput: initial.output, runs: initial.runs },
    baselineFinal: { value: baseline },
    rounds: rows,
    keptCommits: kept,
    logPath,
    stoppedBecause,
    remeasureProvider: verifierProvider ?? null,
  },
  unknownRisk: [
    "Mọi con số do agent đo và báo kèm output thô; script chỉ kiểm số có trong output, không tự chạy lệnh.",
    ...(minDelta === 0 ? ["minDelta=0: mọi cải thiện, kể cả nhiễu nhỏ, được coi là tốt hơn; đo lại bắt buộc khớp chính xác."] : []),
    ...(remeasureSameProvider ? [`Đo lại cùng provider với implementer (${implementerProviderUsed}): provider khác không khả dụng.`] : []),
    ...(guardCommand ? [] : ["Không có guard: không có kiểm tra hồi quy ngoài metric."]),
    `Log từng vòng: ${logPath} (ngoài working tree).`,
    ...(logGaps.length ? [`Agent báo chưa ghi được dòng log của vòng ${logGaps.join(", ")}: file log thiếu dòng (bảng vòng trong kết quả vẫn đủ).`] : []),
  ],
  ownership: { state: "released", reason: "Chỉ commit vòng được giữ, không push, cây đã sạch; Main nghiệm thu." },
  ...extra,
});
const stop = (outcome, reason) => finish("done", outcome, reason);

phase("Vòng tối ưu");
const logHeader = logColumns.join("\t");
for (let round = 1; round <= iterations; round++) {
  if (freshRounds >= perRun) {
    return finish("continue", "partial", `Hết perRun (${perRun} vòng mới) sau vòng ${round - 1}/${iterations}.`, {
      resume: `Chạy lại run_workflow cùng name/scriptPath và CÙNG args, thêm resumeFromRunId = runId của run này. Preflight và các vòng đã xong dùng cache và không tính vào perRun; run mới làm tiếp từ vòng ${round}.`,
      nextRound: round,
    });
  }
  if (freshRounds > 0 && budget.remaining() < roundCost) return stop("budget", `Ngân sách token còn ${budget.remaining()} < chi phí một vòng (${roundCost}).`);
  const spentBefore = budget.spent();
  const label = (step) => `Vòng ${round}: ${step}`;
  const row = { round, decision: "discard", metric: "-", baseline: baseline, delta: "-", guard: "skipped", remeasure: "-", commit: "-", files: "", change: "", reason: "" };
  const history = [pre.priorLog?.trim() ? `Log từ các lần chạy trước (file ${logPath}):\n${pre.priorLog.trim()}` : "", rows.length ? `Các vòng của run này:\n${logTable(rows)}` : ""].filter(Boolean).join("\n") || "(chưa có vòng nào)";

  // 1. Implementer: một thay đổi nguyên tử, chưa commit, không đo.
  const proposed = await agent(
    `Vòng tối ưu ${round}/${iterations}. Mục tiêu: ${direction === "lower" ? "GIẢM" : "TĂNG"} metric đo bằng \`${metricCommand}\`. Baseline hiện tại: ${baseline}. ` +
    `Phải tốt hơn quá ${minDelta} mới được giữ.${guardCommand ? ` Guard (phải xanh): \`${guardCommand}\`.` : ""}\n` +
    `Phạm vi được phép sửa (chỉ trong đây): ${scopeText}.${decisionsFor(round)}\n` +
    `Log các vòng đã thử (đọc kỹ; KHÔNG lặp lại thay đổi đã thử, kể cả đã discard, và không thử biến thể chỉ đổi tên):\n${history}\n` +
    `Việc của bạn: đưa ra ĐÚNG MỘT thay đổi nguyên tử (một ý, một giả thuyết) trong phạm vi, sửa tệp trực tiếp ở working tree. Quy tắc: ` +
    `(a) KHÔNG commit, không push, không chạy lệnh đo hoặc guard (agent khác đo); ` +
    `(b) KHÔNG sửa lệnh đo, guard, test, cấu hình đo hay tệp ngoài phạm vi để làm số đẹp hơn; ` +
    `(c) không nới assertion, không xoá hay skip test; ` +
    `(d) hết ý tưởng mới hợp lý thì status="no_idea" và không sửa gì; chạm boundary chưa có quyết định thì status="blocked" kèm question; ` +
    `(e) description mô tả thay đổi trong một câu, hypothesis nêu vì sao metric sẽ tốt hơn, files là các path đã sửa. ` +
    `Theo writer-rules.md (read_agent_reference agent "implementer"), giao thức vòng ở optimize-loop.md cùng thư mục. Thất bại giữa chừng thì status="failed"; không tự hoàn nguyên, vòng sẽ được restore.`,
    { ...select(implementer), agentType: "implementer", label: label("thay đổi"), phase: "Vòng tối ưu", schema: proposalSchema, includeProvider: true },
  );
  if (proposed) { implementerProviderUsed = proposed.provider; implementerModelUsed = proposed.model; }
  const change = proposed?.value;
  if (change?.status === "blocked") {
    return needsDecision([{ id: `opt-boundary-r${round}`, question: change.question || "Thay đổi tiếp theo chạm boundary chưa có quyết định." }], { step: "propose", round, rows });
  }
  if (change?.status === "no_idea") return stop("no_more_ideas", `Implementer hết ý tưởng mới ở vòng ${round}.`);
  row.change = change?.description ?? "";
  row.files = (change?.files ?? []).join(",");

  let verdict = "";
  let dirty = [];
  let again;
  if (!change || change.status !== "changed") verdict = change ? `Implementer báo ${change.status}.` : "Agent đề xuất lỗi hoặc không trả đúng schema.";
  else if (rows.some((past) => normalize(past.change) === normalize(change.description))) verdict = `Lặp lại thay đổi đã thử ở vòng ${rows.find((past) => normalize(past.change) === normalize(change.description)).round}.`;

  // 2. Đo.
  if (!verdict) {
    const measure = await agent(
      `Đo metric cho vòng tối ưu ${round} (thay đổi: ${clip(change.description, 200)}; files: ${row.files || "-"}). KHÔNG sửa tệp, không commit, không restore. Chạy ĐÚNG MỘT LẦN trên working tree hiện tại: ${metricCommand}\n` +
      `Trả ran, exitCode, output (đuôi output thô, không rút gọn thành "ok"), value (con số metric lệnh in ra, đúng như in, không tự tính hay làm tròn; nhiều số thì lấy số của dòng kết quả chính). ` +
      `Cũng trả head = git rev-parse HEAD và dirtyPaths = đường dẫn trong git status --porcelain -uall (kể cả untracked). Che secret thành <REDACTED>.`,
      { agentType: "explorer", label: label("đo"), phase: "Vòng tối ưu", schema: measureSchema },
    );
    if (measure && measure.head !== currentHead) {
      return needsDecision([{ id: `opt-dirty-r${round}`, question: `HEAD đổi từ ${currentHead} sang ${measure.head || "(không rõ)"} trong vòng ${round}: implementer đã commit trái quy tắc. Xử lý thủ công rồi chạy mới.` }], { step: "measure", round, rows });
    }
    dirty = measure?.dirtyPaths ?? [];
    const outside = dirty.map((line) => line.replace(/^\s*\S+\s+/, "")).filter((path) => !inScope(path));
    if (!measure) verdict = "Agent đo lỗi hoặc không trả đúng schema.";
    else if (!measured(measure)) verdict = `Phép đo không hợp lệ (ran=${measure.ran}, exit ${measure.exitCode}, value ${measure.value}; số phải có trong output thô).`;
    else {
      row.metric = measure.value;
      row.delta = round2(better(measure.value, baseline));
      if (!dirty.length) verdict = "Không có thay đổi nào trong working tree.";
      else if (outside.length) verdict = `Thay đổi chạm ngoài scope: ${outside.slice(0, 5).join(", ")}.`;
      else if (better(measure.value, baseline) <= minDelta) verdict = `Không tốt hơn baseline quá minDelta (${baseline} → ${measure.value}, Δ ${row.delta} ≤ ${minDelta}).`;
    }
    if (!verdict) {
      // 3. Guard chạy trước khi quyết định keep.
      if (guardCommand) {
        const guard = await agent(
          `Chạy guard cho vòng tối ưu ${round} (thay đổi: ${clip(change.description, 200)}; files: ${row.files || "-"}). KHÔNG sửa tệp. Chạy ĐÚNG MỘT LẦN trên working tree hiện tại: ${guardCommand}\n` +
          `Trả ran, exitCode và output (đuôi output thô). Che secret thành <REDACTED>.`,
          { agentType: "explorer", label: label("guard"), phase: "Vòng tối ưu", schema: guardSchema },
        );
        const green = Boolean(guard) && guard.ran === true && guard.exitCode === 0;
        row.guard = green ? "pass" : "fail";
        if (!green) verdict = guard ? `Guard đỏ (exit ${guard.exitCode}): ${clip(tail(guard.output, 300), 200)}` : "Guard lỗi hoặc không trả đúng schema (coi là đỏ).";
      } else row.guard = "none";
    }
    if (!verdict) {
      // 4. Keep cần agent khác đo lại độc lập (không biết số của lần đo trước).
      const remeasured = await agent(
        `Đo lại độc lập metric của một thay đổi chưa commit trong working tree (vòng ${round}: ${clip(change.description, 200)}; files: ${row.files || "-"}). KHÔNG sửa tệp, không commit, không restore. Chạy ĐÚNG MỘT LẦN: ${metricCommand}\n` +
        `Trả ran, exitCode, output (đuôi output thô), value (con số metric lệnh in ra, đúng như in) và head = git rev-parse HEAD. Che secret thành <REDACTED>.`,
        { ...select(verifier), agentType: "verifier", label: label("đo lại"), phase: "Vòng tối ưu", schema: remeasureSchema,
          excludedProvider: implementerProviderUsed, excludedModel: implementerModelUsed, includeProvider: true },
      );
      again = remeasured?.value;
      if (remeasured) {
        verifierProvider = remeasured.provider;
        if (remeasured.provider === implementerProviderUsed) remeasureSameProvider = true;
      }
      if (!again) verdict = "Agent đo lại lỗi hoặc không trả đúng schema.";
      else if (again.head !== currentHead) verdict = `Đo lại chạy trên HEAD ${again.head || "(không rõ)"} thay vì ${currentHead}.`;
      else if (!measured(again)) verdict = `Đo lại không hợp lệ (ran=${again.ran}, exit ${again.exitCode}, value ${again.value}).`;
      else {
        row.remeasure = again.value;
        if (Math.abs(again.value - measure.value) > Math.max(minDelta, 1e-9)) verdict = `Đo lại lệch: ${measure.value} vs ${again.value} (> ${Math.max(minDelta, 1e-9)}).`;
        else if (better(again.value, baseline) <= minDelta) verdict = `Đo lại không còn tốt hơn baseline quá minDelta (${again.value}).`;
      }
    }
  }

  if (verdict) {
    // Discard: git restore scope, xoá file mới của vòng, kiểm cây sạch, ghi log.
    row.reason = verdict;
    const restored = await agent(
      `Discard vòng tối ưu ${round}: đưa working tree về đúng HEAD ${currentHead}. Lý do bỏ: ${verdict}\n` +
      `1. Chạy git restore --source=HEAD --staged --worktree -- ${scope.map((entry) => `"${entry}"`).join(" ")} (chỉ phạm vi này). Không dùng git reset --hard, git clean, git checkout -- . hay stash. ` +
      `File MỚI (untracked) do vòng này tạo: cây sạch lúc bắt đầu vòng nên mọi file untracked (không bị ignore) NẰM TRONG phạm vi (đọc từ git status --porcelain -uall; đã biết: ${dirty.filter((line) => line.startsWith("??")).map((line) => line.slice(3)).join(", ") || "chưa có danh sách"}) là của vòng này: xoá từng file bằng rm. Không xoá file ngoài phạm vi.\n` +
      `2. Chạy git status --porcelain -uall; dirtyPaths = các dòng còn lại (phải rỗng). head = git rev-parse HEAD; restored = true chỉ khi dirtyPaths rỗng và head = ${currentHead}.\n` +
      `3. Ghi log: tạo thư mục cha của "${logPath}" nếu chưa có; nếu file chưa có thì ghi dòng tiêu đề (cột cách nhau bằng TAB): ${logHeader}; rồi THÊM ĐÚNG MỘT dòng sau vào cuối file (các cột cách nhau bằng TAB, không sửa dòng khác): ${logRow({ ...row, decision: "discard" })}\n` +
      `logAppended = true khi đã ghi. Không commit. Lỗi thì ghi vào failure.`,
      { ...select(implementer), agentType: "implementer", label: label("bỏ"), phase: "Vòng tối ưu", schema: discardSchema },
    );
    if (!restored || !restored.restored || restored.dirtyPaths.length || restored.head !== currentHead) {
      return needsDecision(
        [{ id: `opt-dirty-r${round}`, question: `Không khôi phục sạch cây sau khi bỏ vòng ${round} (${restored ? `còn ${restored.dirtyPaths.slice(0, 5).join(", ") || "không rõ"}` : "agent restore lỗi"}). Dọn thủ công rồi chạy mới?` }],
        { step: "discard", round, rows: [...rows, row] },
      );
    }
    row.decision = "discard";
    if (!restored.logAppended) logGaps.push(round);
    consecutiveDiscards++;
  } else {
    // Keep: commit đúng path của vòng, ghi log kèm SHA.
    row.decision = "keep";
    row.reason = `Tốt hơn baseline ${baseline} → ${again.value} (Δ ${row.delta}), guard ${row.guard}, đo lại khớp.`;
    const paths = dirty.map((line) => line.replace(/^\s*\S+\s+/, ""));
    const committed = await agent(
      `Commit vòng tối ưu ${round} đã được giữ (HEAD hiện tại ${currentHead}). Theo commit gate của writer-rules.md: chỉ stage đúng các path sau (git add -- <path>), không git add -A/./commit -a, kiểm return code trước khi lấy SHA, KHÔNG push, không amend:\n${paths.map((path) => `- ${path}`).join("\n")}\n` +
      `Commit message conventional, ví dụ "perf: ${clip(row.change, 80)} (${direction === "lower" ? "giảm" : "tăng"} metric ${baseline} → ${again.value})". sha = git rev-parse HEAD sau commit (40 ký tự), branch = git branch --show-current. ` +
      `Sau commit chạy git status --porcelain -uall: treeClean = true khi rỗng.\n` +
      `Ghi log: tạo thư mục cha của "${logPath}" nếu chưa có; file chưa có thì ghi dòng tiêu đề (cột cách nhau bằng TAB): ${logHeader}; rồi THÊM ĐÚNG MỘT dòng sau (các cột cách nhau bằng TAB) vào cuối file, thay {{SHA}} bằng SHA thật: ${logRow({ ...row, commit: "{{SHA}}" })}\n` +
      `logAppended = true khi đã ghi. Lỗi thì ghi vào failure, không tự sửa thêm.`,
      { ...select(implementer), agentType: "implementer", label: label("giữ"), phase: "Vòng tối ưu", schema: keepSchema },
    );
    if (!committed || !sha40.test(committed.sha) || committed.sha === currentHead || !committed.treeClean) {
      return needsDecision(
        [{ id: `opt-commit-r${round}`, question: `Commit vòng ${round} không đạt (${committed ? committed.failure || `sha ${committed.sha || "(trống)"}, treeClean=${committed.treeClean}` : "agent commit lỗi"}). Kiểm tra repo rồi chạy mới?` }],
        { step: "commit", round, rows: [...rows, row] },
      );
    }
    row.commit = committed.sha;
    if (!committed.logAppended) logGaps.push(round);
    kept.push({ round, sha: committed.sha, change: row.change, files: row.files, before: baseline, after: again.value, message: committed.message });
    for (const path of paths) keptFiles.add(path);
    currentHead = committed.sha;
    baseline = again.value;
    consecutiveDiscards = 0;
  }
  rows.push(row);

  const cost = budget.spent() - spentBefore;
  if (cost > 0) { freshRounds++; roundCost = Math.max(roundCost, cost); }
  if (consecutiveDiscards >= maxDiscards) return stop("plateau", `${maxDiscards} lần discard liên tiếp (vòng ${round - maxDiscards + 1}–${round}).`);
}

return stop("complete", `Đủ ${iterations} vòng.`);
