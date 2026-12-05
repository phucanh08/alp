export const meta = {
  name: "Chẩn đoán và sửa lỗi",
  description: "Dựng một lệnh đỏ tất định cho triệu chứng, thu nhỏ repro, kiểm 3–5 giả thuyết song song, sửa kèm regression test RED→GREEN (writer duy nhất, được commit, không push) rồi verify chéo provider.",
  phases: [
    { title: "Dựng vòng phản hồi", detail: "Một lệnh đỏ tất định; không dựng được thì cần quyết định" },
    { title: "Thu nhỏ và baseline" },
    { title: "Giả thuyết", detail: "3–5 giả thuyết falsifiable, kiểm song song tối đa 4 agent chỉ đọc" },
    { title: "Sửa", detail: "bug-fixer, tối đa 3 lần; thất bại cả 3 thì cần quyết định" },
    { title: "Verify chéo", detail: "verifier khác provider với bên sửa" },
  ],
};

// args: { symptom (bắt buộc), scope?, decisions?, fixer?, verifier? }
// Sandbox không chạy shell: mọi lệnh chạy qua agent() có Bash và trả output thô theo schema.
// Cần người dùng thì trả { status: "needs_decision", questions }; chạy tiếp bằng resumeFromRunId + args.decisions.
// Cache theo prompt: mỗi bước chỉ nhận đúng nhóm quyết định của nó (id bắt đầu bằng "loop-" hoặc "fix-"),
// nên resume sau lần sửa thất bại dùng lại các bước chẩn đoán đã xong.

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const bool = { type: "boolean" };
const strings = { type: "array", items: string };

const loopSchema = object({
  ok: bool,
  command: string,
  output: string,
  deterministic: bool,
  reproRate: string,
  methodsTried: strings,
  reason: string,
});
const baselineSchema = object({
  ok: bool,
  minimalCommand: string,
  minimalOutput: string,
  originalOutput: string,
  symptomMatched: bool,
  sensitive: bool,
  sensitiveReason: string,
  baseSha: string,
  branch: string,
  dirtyPaths: strings,
  reason: string,
});
const hypothesesSchema = object({
  hypotheses: {
    type: "array",
    items: object({ id: string, claim: string, prediction: string, probe: string }),
  },
});
const testSchema = object({
  id: string,
  verdict: { type: "string", enum: ["confirmed", "refuted", "inconclusive"] },
  evidence: string,
  suggestedSeam: string,
});
const attemptSchema = object({
  status: { type: "string", enum: ["fixed", "failed", "blocked"] },
  rootCause: string,
  summary: string,
  changedFiles: strings,
  regression: object({ added: bool, test: string, seamNote: string, redOutput: string, greenOutput: string }),
  mutation: object({ done: bool, mutate: string, redOutput: string, restored: bool, greenOutput: string }),
  loopOutputAfter: string,
  debugGrep: string,
  commit: object({ sha: string, base: string, branch: string, message: string }),
  failure: string,
  question: string,
});
const verifySchema = object({
  verdict: { type: "string", enum: ["pass", "fail", "uncertain"] },
  checks: {
    type: "array",
    items: object({ name: string, command: string, output: string, passed: bool }),
  },
  headSha: string,
  shaReadable: bool,
  debugTagsFound: bool,
  notes: string,
});

const sha = /^[0-9a-f]{40}$/;
const maxAttempts = 3;
const maxProbes = 4;

const symptom = args?.symptom;
if (typeof symptom !== "string" || !symptom.trim()) throw new Error("args.symptom bắt buộc: mô tả triệu chứng (hành vi mong đợi, hành vi thực tế, nơi quan sát).");
const scope = args?.scope;
if (scope !== undefined && typeof scope !== "string") throw new Error("args.scope phải là chuỗi (đường dẫn hoặc vùng code được phép sửa).");
const decisions = args?.decisions;
if (decisions !== undefined && (typeof decisions !== "object" || decisions === null || Array.isArray(decisions))) {
  throw new Error("args.decisions phải là object { <id câu hỏi>: <câu trả lời> }.");
}
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const fixer = args?.fixer;
const verifier = args?.verifier;
const fixerProvider = explicitProvider(fixer);
// Hai provider chọn rõ trùng nhau chỉ bị chặn khi còn ≥2 provider bật; còn đúng một provider thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && fixerProvider && fixerProvider === explicitProvider(verifier)) throw new Error("Chọn provider khác bên sửa cho verifier.");

const decisionsFor = (prefix) => {
  const entries = Object.entries(decisions ?? {}).filter(([id]) => id.startsWith(prefix));
  return entries.length
    ? `\nQuyết định của người dùng (đã trả lời cho lần chạy trước):\n${entries.map(([id, answer]) => `- ${id}: ${String(answer)}`).join("\n")}`
    : "";
};
const scopeText = scope ? `\nPhạm vi được phép sửa/đọc: ${scope}` : "";
const needsDecision = (questions, context) => ({ status: "needs_decision", questions, context });
const select = (selection) => ({ provider: selection?.provider, model: selection?.model, effort: selection?.effort });

const commonRules =
  `Không sửa tệp trong repo ở bước này: rig, harness, log tạm đặt ở /tmp. Che secret thành <REDACTED>. ` +
  `Cần chi tiết cách làm thì gọi read_agent_reference với agent "bug-fixer", path "diagnosis-loop.md" hoặc "hypotheses-instrument.md".`;

// Bước 1: vòng phản hồi.
phase("Dựng vòng phản hồi");
const loop = await agent(
  `Triệu chứng cần sửa:\n${symptom}${scopeText}${decisionsFor("loop-")}\n\n` +
  `Dựng MỘT lệnh duy nhất tái hiện đúng triệu chứng trên (Phase 1 của diagnosis-loop.md). Lệnh phải: đỏ đúng triệu chứng người báo (không phải lỗi khác gần đó), tất định, chạy tính bằng giây, tự chạy được không cần người. ` +
  `Chạy nó ít nhất một lần và dán output thật vào output. Bug không tất định thì tăng tỷ lệ tái hiện (lặp, song song, thêm tải) và ghi reproRate. ` +
  `ok=true chỉ khi lệnh đã chạy, đỏ đúng triệu chứng và deterministic=true (hoặc reproRate đủ cao để debug). Không dựng được: ok=false, liệt kê methodsTried và nói rõ cần gì (môi trường, log, artifact, quyền thêm instrument) trong reason. ` +
  `Không chuyển sang giả thuyết, không đọc code để dựng lý thuyết khi chưa có lệnh.\n${commonRules}`,
  { ...select(fixer), agentType: "bug-fixer", label: "Dựng vòng phản hồi", phase: "Dựng vòng phản hồi", schema: loopSchema },
);
if (!loop) return needsDecision(
  [{ id: "loop-retry", question: "Bước dựng vòng phản hồi lỗi hoặc không trả đúng schema. Chạy lại, hay cung cấp thêm môi trường/log để dựng lệnh đỏ?" }],
  { step: "loop" },
);
if (!loop.ok || !loop.command.trim() || !loop.deterministic && !loop.reproRate.trim()) {
  return needsDecision(
    [{
      id: "loop-env",
      question: "Chưa dựng được một lệnh đỏ tất định cho triệu chứng. Cần một trong: quyền vào môi trường tái hiện được; artifact đã che secret (HAR, log, core dump, video có timestamp); quyền thêm instrument tạm; hoặc người thật thao tác theo hitl-loop.template.sh. " +
        (loop.reason || ""),
    }],
    { step: "loop", methodsTried: loop.methodsTried, reason: loop.reason, partialCommand: loop.command, partialOutput: loop.output },
  );
}

// Bước 2: thu nhỏ repro, chụp baseline.
phase("Thu nhỏ và baseline");
const baseline = await agent(
  `Lệnh đỏ đã dựng (triệu chứng: ${symptom}):\n${loop.command}\nOutput lần chạy đầu:\n${loop.output}\nTỷ lệ tái hiện: ${loop.reproRate || "tất định"}.${decisionsFor("loop-")}\n\n` +
  `1. Chạy lại lệnh gốc, dán output vào originalOutput và xác nhận đỏ đúng triệu chứng (symptomMatched).\n` +
  `2. Thu nhỏ từng thứ một (input, caller, config, data, bước), chạy lại sau mỗi lần cắt, chỉ giữ thứ gánh lỗi. Lệnh tối giản vào minimalCommand/minimalOutput. Không thu nhỏ được thì minimalCommand = lệnh gốc.\n` +
  `3. sensitive=true nếu code liên quan là auth, tiền, state machine hoặc security (giải thích ngắn ở sensitiveReason).\n` +
  `4. Chụp baseline git: baseSha = git rev-parse HEAD (40 ký tự), branch = git branch --show-current, dirtyPaths = đường dẫn trong git status --porcelain (đã thay đổi trước khi sửa).\n` +
  `ok=false nếu lệnh không còn đỏ hoặc đỏ vì lỗi khác triệu chứng; nêu lý do.\n${commonRules}`,
  { ...select(fixer), agentType: "bug-fixer", label: "Thu nhỏ repro và baseline", phase: "Thu nhỏ và baseline", schema: baselineSchema },
);
if (!baseline || !baseline.ok || !baseline.symptomMatched || !baseline.minimalCommand.trim() || !sha.test(baseline.baseSha)) {
  return needsDecision(
    [{
      id: "loop-baseline",
      question: "Lệnh đỏ không giữ được khi chạy lại hoặc đỏ vì lỗi khác triệu chứng, hoặc không chụp được baseline git. Cung cấp thêm thông tin tái hiện hay chấp nhận lệnh khác?",
    }],
    { step: "baseline", command: loop.command, reason: baseline?.reason ?? "Bước baseline lỗi hoặc không trả đúng schema." },
  );
}

// Bước 3: giả thuyết, kiểm song song bằng agent chỉ đọc.
phase("Giả thuyết");
const generated = await agent(
  `Triệu chứng: ${symptom}${scopeText}\nLệnh tối giản: ${baseline.minimalCommand}\nOutput:\n${baseline.minimalOutput}\n\n` +
  `Viết 3–5 giả thuyết xếp hạng (cái khả dĩ nhất đứng đầu) cho nguyên nhân. Mỗi giả thuyết falsifiable: claim, prediction dạng "Nếu X là nguyên nhân thì đổi Y làm bug biến mất / đổi Z làm nặng hơn", và probe (một lệnh hoặc quan sát phân biệt được giả thuyết, đổi một biến mỗi lần; log tạm gắn tag [DEBUG-xxxx] chỉ đặt ở bản copy /tmp). Đọc code để lập giả thuyết là được vì đã có lệnh đỏ.\n${commonRules}`,
  { ...select(fixer), agentType: "bug-fixer", label: "Lập giả thuyết", phase: "Giả thuyết", schema: hypothesesSchema },
);
const hypotheses = generated?.hypotheses?.slice(0, 5) ?? [];
if (hypotheses.length < 3) log("Bước giả thuyết trả ít hơn 3 giả thuyết; vẫn tiếp tục sửa với kết quả hiện có.");
const probed = await parallel(hypotheses.slice(0, maxProbes).map((hypothesis) => () => agent(
  `Kiểm giả thuyết ${hypothesis.id} bằng cách thử bác bỏ nó. Chỉ đọc repo; log tạm hoặc sửa thử đặt ở bản copy trong /tmp, không sửa tệp trong checkout. Không khởi động server hoặc dùng port độc quyền trừ khi lệnh tối giản cần.\n` +
  `Triệu chứng: ${symptom}\nLệnh tối giản: ${baseline.minimalCommand}\n` +
  `Giả thuyết: ${hypothesis.claim}\nDự đoán: ${hypothesis.prediction}\nProbe gợi ý: ${hypothesis.probe}\n` +
  `Trả verdict (confirmed khi dự đoán đúng với bằng chứng chạy được; refuted khi sai; inconclusive khi chưa đủ), evidence (lệnh + output thật, trích dẫn tệp:dòng) và suggestedSeam (vị trí code nơi một test quan sát được hành vi này, rỗng nếu chưa rõ). Không chọn confirmed chỉ vì nghe hợp lý.`,
  { agentType: "explorer", label: `Kiểm giả thuyết ${hypothesis.id}`, phase: "Giả thuyết", schema: testSchema },
)));
const findings = hypotheses.slice(0, maxProbes).map((hypothesis, index) => ({
  ...hypothesis,
  verdict: probed[index]?.verdict ?? "inconclusive",
  evidence: probed[index]?.evidence ?? "Agent kiểm không trả kết quả theo schema.",
  suggestedSeam: probed[index]?.suggestedSeam ?? "",
}));
const confirmed = findings.filter(({ verdict }) => verdict === "confirmed");
const rootCauseConfirmed = confirmed.length > 0;
const hypothesisText = findings.length
  ? findings.map((item) => `- ${item.id} [${item.verdict}] ${item.claim}\n  Bằng chứng: ${item.evidence}\n  Seam gợi ý: ${item.suggestedSeam || "(chưa rõ)"}`).join("\n")
  : "(không có giả thuyết nào)";

// Bước 4: sửa. Một writer duy nhất, tối đa 3 lần.
phase("Sửa");
const level = baseline.sensitive ? "L3 (RED→GREEN rồi MUTATE→RED→RESTORE→GREEN trên bản copy /tmp)" : "L2 (RED→GREEN)";
const attempts = [];
let accepted;
let fixerProviderUsed;
let fixerModelUsed;
for (let number = 1; number <= maxAttempts && !accepted; number++) {
  const history = attempts.length
    ? `\nCác lần sửa trước đã thất bại (không lặp lại cách đó):\n${attempts.map((item, index) => `Lần ${index + 1}: ${item.failure || item.summary}${item.sha ? ` (đã commit ${item.sha}, đừng giả định nó đúng)` : ""}`).join("\n")}`
    : "";
  const result = await agent(
    `Bạn là writer duy nhất. Sửa lỗi theo kết quả chẩn đoán, lần ${number}/${maxAttempts}.${scopeText}${decisionsFor("fix-")}\n` +
    `Triệu chứng: ${symptom}\nLệnh gốc (chưa thu nhỏ): ${loop.command}\nLệnh tối giản: ${baseline.minimalCommand}\nOutput lỗi:\n${baseline.minimalOutput}\n` +
    `Giả thuyết đã kiểm${rootCauseConfirmed ? "" : " (CHƯA có giả thuyết nào được xác nhận: tự xác nhận nguyên nhân bằng bằng chứng trước khi sửa)"}:\n${hypothesisText}${history}\n` +
    `Base: ${baseline.baseSha} trên nhánh ${baseline.branch || "(detached)"}. Path đã dirty trước khi bắt đầu, không stage: ${baseline.dirtyPaths.join(", ") || "(không có)"}.\n\n` +
    `Làm theo thứ tự:\n` +
    `1. Viết regression test trước ở seam đúng (seam chạy lại đúng pattern gây bug ở call site thật). Expected lấy từ bug report/contract, không từ output hiện tại. Chạy và dán output RED (đỏ vì đúng lỗi) vào regression.redOutput. Không có seam đúng thì regression.added=false và ghi lý do vào seamNote: đó là một phát hiện (kiến trúc đang ngăn khoá bug), vẫn dùng lệnh gốc làm bằng chứng RED→GREEN.\n` +
    `2. Sửa nguyên nhân gốc, không vá triệu chứng. Chạy lại để thấy GREEN, dán vào regression.greenOutput. Chạy lại lệnh gốc, dán vào loopOutputAfter.\n` +
    `3. Mức proof yêu cầu: ${level}.` + (baseline.sensitive ? ` Lý do: ${baseline.sensitiveReason}. Mutation không bao giờ vào commit.` : "") + `\n` +
    `4. Dọn: grep -rn '\\[DEBUG-' trong path đã sửa, dán kết quả vào debugGrep (phải rỗng).\n` +
    `5. Commit theo commit gate của writer-rules.md (read_agent_reference agent "implementer", path "writer-rules.md"): chỉ stage đúng path đã sửa, kiểm return code, KHÔNG push. Điền commit.sha (40 ký tự), commit.base, commit.branch, commit.message.\n` +
    `Nếu lần này thất bại (test không đỏ đúng lỗi, vẫn đỏ sau sửa, hoặc lộ lỗi mới): hoàn nguyên đúng các thay đổi của bạn bằng git restore trên path của bạn và xoá tệp bạn tạo (không git reset --hard, không git clean), để cây làm việc như lúc bắt đầu, rồi trả status="failed" kèm failure nêu đã thử gì và vì sao thất bại. ` +
    `Chạm boundary chưa có quyết định (schema, public API, hợp đồng giữa module) hoặc spec mâu thuẫn: dừng, status="blocked", đặt câu hỏi vào question. Không tự nghiệm thu.\n` +
    `Cách làm chi tiết: read_agent_reference agent "bug-fixer", path "diagnosis-loop.md".`,
    { ...select(fixer), agentType: "bug-fixer", label: `Sửa lần ${number}`, phase: "Sửa", schema: attemptSchema, includeProvider: true },
  );
  if (!result) {
    attempts.push({ status: "failed", failure: "Agent sửa lỗi hoặc không trả đúng schema.", summary: "", sha: "" });
    continue;
  }
  const { provider, value } = result;
  fixerProviderUsed = provider;
  fixerModelUsed = result.model;
  if (value.status === "blocked") {
    return needsDecision(
      [{ id: "fix-boundary", question: value.question || "Bản sửa chạm boundary chưa có quyết định." }],
      { step: "fix", attempt: number, rootCause: value.rootCause, summary: value.summary, hypotheses: findings },
    );
  }
  const problems = [];
  if (value.status !== "fixed") problems.push(value.failure || "Agent báo thất bại.");
  else {
    if (!sha.test(value.commit.sha)) problems.push("Thiếu SHA commit đầy đủ.");
    if (!value.regression.redOutput.trim() || !value.regression.greenOutput.trim()) {
      if (value.regression.added) problems.push("Thiếu output RED hoặc GREEN của regression test.");
    }
    if (!value.regression.added && !value.regression.seamNote.trim()) problems.push("Không có regression test mà cũng không ghi lý do (seamNote).");
    if (baseline.sensitive && !(value.mutation.done && value.mutation.restored && value.mutation.redOutput.trim() && value.mutation.greenOutput.trim())) {
      problems.push("Thiếu bằng chứng MUTATE→RED→RESTORE→GREEN cho phần nhạy cảm.");
    }
    if (value.debugGrep.trim()) problems.push(`Còn log debug: ${value.debugGrep.slice(0, 200)}`);
  }
  if (problems.length) {
    attempts.push({
      status: "failed", summary: value.summary, sha: sha.test(value.commit?.sha ?? "") ? value.commit.sha : "",
      failure: problems.join(" "), rootCause: value.rootCause,
    });
  } else {
    accepted = value;
  }
}
if (!accepted) {
  return needsDecision(
    [{
      id: "fix-architecture",
      question: `Đã sửa ${maxAttempts} lần mà vẫn thất bại. Nghi vấn kiến trúc (lỗi lộ ra ở chỗ khác sau mỗi lần sửa, hoặc không có seam đúng để khoá bug). Muốn đổi hướng tiếp cận, mở rộng phạm vi, hay dừng?`,
    }],
    { step: "fix", attempts, hypotheses: findings, rootCauseConfirmed },
  );
}

// Bước 5: verify chéo bằng provider khác bên sửa.
phase("Verify chéo");
const verification = await agent(
  `Verify bản sửa đã commit, độc lập với bên sửa. Không sửa tệp. Triệu chứng: ${symptom}\n` +
  `Commit cần kiểm: ${accepted.commit.sha} (base ${baseline.baseSha}). Nguyên nhân bên sửa nêu: ${accepted.rootCause}\n` +
  `Kiểm tra và dán output thật:\n` +
  `1. git cat-file -e ${accepted.commit.sha}^{commit} và git merge-base --is-ancestor ${baseline.baseSha} ${accepted.commit.sha}; git show --stat ${accepted.commit.sha} chỉ chứa tệp liên quan bản sửa. headSha = git rev-parse HEAD; shaReadable=true khi commit đọc được và nằm trong lịch sử HEAD.\n` +
  `2. Chạy lại LỆNH GỐC chưa thu nhỏ: ${loop.command} — phải không còn tái hiện triệu chứng.\n` +
  `3. ${accepted.regression.added ? `Chạy regression test "${accepted.regression.test}" — phải xanh. Xem test có kiểm đúng triệu chứng, expected không lấy từ output code hiện tại, assertion không bị nới.` : `Bên sửa không thêm regression test (lý do: ${accepted.regression.seamNote}). Đánh giá lý do đó có hợp lý không.`}\n` +
  `4. grep -rn '\\[DEBUG-' trên các tệp đã đổi (${accepted.changedFiles.join(", ") || "xem git show"}). debugTagsFound=true nếu còn.\n` +
  `5. Chạy kiểm tra liên quan khác của repo (typecheck/test) nếu có và rẻ.\n` +
  `verdict=pass chỉ khi mọi kiểm tra trên đạt; fail khi có kiểm tra đỏ; uncertain khi không chạy được. Không dùng "chắc là".`,
  { ...select(verifier), agentType: "verifier", label: "Verify chéo", phase: "Verify chéo", schema: verifySchema,
    excludedProvider: fixerProviderUsed, excludedModel: fixerModelUsed, includeProvider: true },
);
const verified = verification?.value;
const sameProvider = verification && verification.provider === fixerProviderUsed;
if (sameProvider) log(`Verify cùng provider (${fixerProviderUsed}): provider khác không khả dụng, nên độ độc lập thấp hơn.`);
if (!verified) log("Verifier chưa trả được kết quả theo schema.");
const passed = verified?.verdict === "pass" && verified.shaReadable && !verified.debugTagsFound;

// Handoff 6 ô.
const unknownRisk = [];
if (!rootCauseConfirmed) unknownRisk.push("Chưa giả thuyết nào được xác nhận trước khi sửa; nguyên nhân do bên sửa tự xác nhận.");
if (!accepted.regression.added) unknownRisk.push(`Không có regression test ở seam đúng (phát hiện kiến trúc): ${accepted.regression.seamNote}`);
if (attempts.length) unknownRisk.push(`${attempts.length} lần sửa trước thất bại trước khi lần ${attempts.length + 1} được nhận.`);
if (sameProvider) unknownRisk.push(`Verify cùng provider (${fixerProviderUsed}).`);
if (!verified) unknownRisk.push("Verifier không trả kết quả.");
else if (!passed) unknownRisk.push(`Verify chưa đạt: ${verified.verdict}. ${verified.notes}`);
return {
  status: "done",
  outcome: passed ? "complete" : "partial",
  candidate: { sha: accepted.commit.sha, base: baseline.baseSha, branch: accepted.commit.branch || baseline.branch },
  scope: { changedFiles: accepted.changedFiles, loopCommand: loop.command, minimalCommand: baseline.minimalCommand },
  verification: {
    proofLevel: baseline.sensitive ? "L3" : "L2",
    regression: accepted.regression,
    mutation: accepted.mutation,
    loopOutputAfter: accepted.loopOutputAfter,
    independent: verified ? { verdict: verified.verdict, checks: verified.checks, headSha: verified.headSha, notes: verified.notes } : null,
  },
  rootCause: accepted.rootCause,
  hypotheses: findings,
  unknownRisk,
  ownership: { state: "released", reason: "Writer đã commit, không push; Main nghiệm thu." },
};
