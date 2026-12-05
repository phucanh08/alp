export const meta = {
  name: "Triển khai và kiểm chứng",
  description: "Vòng tối đa 3 lần: implementer viết/sửa (writer duy nhất, được commit, không push) → agent chạy test và typecheck, trả output thô → review theo phạm vi commit. Dừng khi test xanh và không còn finding Critical/High; quá 3 vòng thì cần quyết định. Tester và reviewer khác provider với implementer.",
  phases: [
    { title: "Kiểm tra đầu vào", detail: "Base, nhánh, lệnh test/typecheck, cây làm việc" },
    { title: "Vòng triển khai", detail: "implementer → test + typecheck → review, tối đa 3 vòng" },
  ],
};

// args: { task (bắt buộc), acceptance (bắt buộc: chuỗi hoặc mảng chuỗi), base?, scope?, decisions?, implementer?, tester?, reviewer? }
// - base: mốc dải commit để review. Mặc định HEAD lúc bắt đầu (chỉ review commit của run này).
// - Provider hiệu lực của tester và reviewer phải khác implementer.
// - Cần quyết định → { status: "needs_decision", questions }; chạy tiếp bằng resumeFromRunId + args.decisions (id bắt đầu "impl-").
// Giới hạn run 30 phút: tối đa 10 agent nối tiếp, quá giờ thì run lỗi (không phải needs_decision) nhưng commit đã tạo và các bước xong vẫn còn;
// chạy tiếp bằng resumeFromRunId. Sandbox không đọc được đồng hồ nên script không tự kiểm thời gian.
// Sandbox không chạy shell: test/typecheck chạy qua agent() có Bash, trả output thô và exit code theo schema.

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
const severity = { type: "string", enum: ["Critical", "High", "Medium", "Low"] };

const checkSchema = object({
  ok: bool,
  base: string,
  branch: string,
  head: string,
  dirtyPaths: strings,
  testCommand: string,
  typecheckCommand: string,
  reason: string,
});
const attemptSchema = object({
  status: { type: "string", enum: ["done", "failed", "blocked"] },
  summary: string,
  changedFiles: strings,
  sensitive: bool,
  proofLevel: { type: "string", enum: ["L1", "L2", "L3"] },
  redOutput: string,
  greenOutput: string,
  mutation: object({ done: bool, mutate: string, redOutput: string, restored: bool, greenOutput: string }),
  commit: object({ sha: string, base: string, branch: string, message: string }),
  failure: string,
  question: string,
});
const testSchema = object({
  headSha: string,
  checks: {
    type: "array",
    items: object({ name: { type: "string", enum: ["test", "typecheck"] }, command: string, ran: bool, exitCode: number, output: string }),
  },
  notes: string,
});
const reviewSchema = object({
  headSha: string,
  findings: {
    type: "array",
    items: object({ id: string, severity, location: string, issue: string, evidence: string }),
  },
  acceptanceMet: bool,
  acceptanceNotes: string,
  sensitive: bool,
  sensitiveReason: string,
});

const sha = /^[0-9a-f]{40}$/;
const maxRounds = 3;

const task = args?.task;
if (typeof task !== "string" || !task.trim()) throw new Error("args.task bắt buộc: mô tả việc cần làm.");
const acceptanceArg = args?.acceptance;
const acceptance = Array.isArray(acceptanceArg) ? acceptanceArg.map(String).join("\n- ") : acceptanceArg;
if (typeof acceptance !== "string" || !acceptance.trim()) throw new Error("args.acceptance bắt buộc: tiêu chí nghiệm thu (chuỗi hoặc mảng chuỗi).");
const baseArg = args?.base;
if (baseArg !== undefined && (typeof baseArg !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._\/@^~-]*$/.test(baseArg) || baseArg.includes(".."))) {
  throw new Error("args.base phải là tên nhánh, tag hoặc SHA hợp lệ.");
}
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
const implementer = args?.implementer;
const tester = args?.tester;
const reviewer = args?.reviewer;
const implementerProvider = explicitProvider(implementer);
// Hai provider chọn rõ trùng nhau chỉ bị chặn khi còn ≥2 provider bật; còn đúng một provider thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && implementerProvider && implementerProvider === explicitProvider(tester)) throw new Error("Chọn provider khác implementer cho tester.");
if (enabledProviders.length > 1 && implementerProvider && implementerProvider === explicitProvider(reviewer)) throw new Error("Chọn provider khác implementer cho reviewer.");
const select = (selection) => ({ provider: selection?.provider, model: selection?.model, effort: selection?.effort });
const needsDecision = (questions, context) => ({ status: "needs_decision", questions, context });
const scopeText = scope ? `\nPhạm vi được phép sửa: ${scope}` : "";
const decisionEntries = Object.entries(decisions ?? {}).filter(([id]) => id.startsWith("impl-"));
const decisionsBlock = decisionEntries.length
  ? `\nQuyết định của người dùng (đã trả lời cho lần chạy trước):\n${decisionEntries.map(([id, answer]) => `- ${id}: ${String(answer)}`).join("\n")}`
  : "";

// Bước 1: kiểm tra sớm.
phase("Kiểm tra đầu vào");
const check = await agent(
  `Chỉ đọc, không sửa tệp. Chuẩn bị cho một vòng triển khai.\n` +
  `1. head = git rev-parse HEAD (40 ký tự); branch = git branch --show-current; dirtyPaths = đường dẫn trong git status --porcelain.\n` +
  `2. base: ${baseArg ? `git rev-parse --verify "${baseArg}^{commit}" và trả SHA đầy đủ; không resolve được thì ok=false.` : `dùng chính head (run này chỉ review commit do nó tạo).`} Nếu base không phải tổ tiên của HEAD (git merge-base --is-ancestor) thì ok=false.\n` +
  `3. testCommand và typecheckCommand: lệnh của repo (đọc package.json scripts, AGENTS.md và bảng chỉ mục docs của nó (CLAUDE.md là fallback), Makefile); rỗng nếu không có. Chỉ nêu lệnh, chưa chạy.\n` +
  `ok=false kèm reason khi git lỗi hoặc đang merge/rebase dở (git ls-files --unmerged có kết quả).`,
  { agentType: "explorer", label: "Kiểm tra đầu vào", phase: "Kiểm tra đầu vào", schema: checkSchema },
);
if (!check) return needsDecision(
  [{ id: "impl-retry", question: "Bước kiểm tra đầu vào lỗi hoặc không trả đúng schema. Chạy lại?" }],
  { step: "check" },
);
if (!check.ok || !sha.test(check.head) || !sha.test(check.base || check.head)) {
  return needsDecision(
    [{ id: "impl-env", question: `Không kiểm tra được base hoặc trạng thái git. ${check.reason || "SHA không hợp lệ."} Chỉnh args.base hoặc xử lý cây làm việc rồi chạy lại?` }],
    { step: "check", reason: check.reason },
  );
}
const base = check.base || check.head;
const commands = `Lệnh test: ${check.testCommand || "(chưa rõ, tự tìm trong package.json, AGENTS.md và bảng docs của nó, CLAUDE.md là fallback)"}; typecheck: ${check.typecheckCommand || "(không có hoặc chưa rõ)"}.`;

// Bước 2: vòng triển khai. Một writer duy nhất; tester và reviewer luôn đọc commit đã ghim.
phase("Vòng triển khai");
const rounds = [];
let implementerProviderUsed;
let implementerModelUsed;
let forceSensitive = "";
let final;
for (let round = 1; round <= maxRounds && !final; round++) {
  const previous = rounds.length ? rounds[rounds.length - 1] : null;
  const feedback = previous
    ? `\nVòng ${previous.round} chưa đạt. Sửa đúng các điểm sau, không làm lại phần đã đạt:\n` +
      (previous.testFailures.length ? `Test/typecheck đỏ:\n${previous.testFailures.map((item) => `- ${item}`).join("\n")}\n` : "") +
      (previous.blockers.length ? `Finding review Critical/High:\n${previous.blockers.map((f) => `- [${f.severity}] ${f.id} ${f.location}: ${f.issue} (${f.evidence})`).join("\n")}\n` : "") +
      (previous.acceptanceGap ? `Tiêu chí nghiệm thu chưa đủ: ${previous.acceptanceGap}\n` : "") +
      (forceSensitive ? `Reviewer xác định phần này nhạy cảm (${forceSensitive}): bắt buộc L3, tức thêm MUTATE→RED→RESTORE→GREEN.\n` : "")
    : "";
  const written = await agent(
    `Bạn là writer duy nhất. ${round === 1 ? "Triển khai" : "Sửa"} theo yêu cầu, vòng ${round}/${maxRounds}.${scopeText}${decisionsBlock}\n` +
    `Việc cần làm: ${task}\nTiêu chí nghiệm thu (expected lấy từ đây, không lấy từ output code hiện tại):\n- ${acceptance}\n` +
    `Base của dải review: ${base}. HEAD lúc bắt đầu: ${check.head} trên nhánh ${check.branch || "(detached)"}. Path đã dirty trước khi bắt đầu, không stage: ${check.dirtyPaths.join(", ") || "(không có)"}. ` +
    `Có thể đã có commit trong ${base}..HEAD từ lần chạy trước: đọc git log trước, không làm lại.${feedback}\n` +
    `${commands}\n\n` +
    `Làm theo writer-rules.md (read_agent_reference agent "implementer", path "writer-rules.md"): ` +
    `1. Viết test cho từng tiêu chí trước, chạy và dán output RED (đỏ vì thiếu hành vi), rồi triển khai, chạy lại dán GREEN. L2 bắt buộc cho hành vi có contract; sensitive=true (auth, tiền, state machine, security) thì L3: thêm MUTATE→RED→RESTORE→GREEN trên bản copy /tmp, mutation không vào commit. ` +
    `2. Không nới assertion, không xoá/skip test, không update snapshot mù. ` +
    `3. Commit gate: chỉ stage đúng path đã sửa, kiểm return code, KHÔNG push; điền commit.sha (40 ký tự), commit.base, commit.branch, commit.message. Sửa tiếp bằng commit mới, không amend SHA cũ. ` +
    `4. Thất bại: hoàn nguyên đúng thay đổi của bạn bằng git restore trên path của bạn (không git reset --hard, không git clean) và trả status="failed" kèm failure. Chạm boundary chưa có quyết định hoặc tiêu chí mâu thuẫn: dừng, status="blocked", đặt câu hỏi vào question. Không tự nghiệm thu.`,
    { ...select(implementer), agentType: "implementer", label: `Triển khai vòng ${round}`, phase: "Vòng triển khai", schema: attemptSchema, includeProvider: true },
  );
  if (!written) {
    rounds.push({ round, status: "failed", failure: "Agent triển khai lỗi hoặc không trả đúng schema.", testFailures: [], blockers: [], acceptanceGap: "" });
    continue;
  }
  implementerProviderUsed = written.provider;
  implementerModelUsed = written.model;
  const attempt = written.value;
  if (attempt.status === "blocked") {
    return needsDecision(
      [{ id: "impl-boundary", question: attempt.question || "Việc triển khai chạm boundary chưa có quyết định." }],
      { step: "implement", round, summary: attempt.summary, rounds },
    );
  }
  const problems = [];
  if (attempt.status !== "done") problems.push(attempt.failure || "Agent báo thất bại.");
  else {
    if (!sha.test(attempt.commit.sha)) problems.push("Thiếu SHA commit đầy đủ.");
    // Sàn L2 (writer-rules.md §2): feature có contract luôn cần RED→GREEN, không để writer tự hạ xuống L1.
    if (attempt.proofLevel === "L1") problems.push("L1 không đủ cho hành vi có contract: cần L2 (RED→GREEN).");
    if (!attempt.redOutput.trim() || !attempt.greenOutput.trim()) problems.push("Thiếu output RED hoặc GREEN của test mới.");
    if ((attempt.sensitive || forceSensitive) && !(attempt.mutation.done && attempt.mutation.restored && attempt.mutation.redOutput.trim() && attempt.mutation.greenOutput.trim())) {
      problems.push("Thiếu bằng chứng MUTATE→RED→RESTORE→GREEN cho phần nhạy cảm.");
    }
  }
  if (problems.length) {
    rounds.push({ round, status: "failed", failure: problems.join(" "), summary: attempt.summary, testFailures: [problems.join(" ")], blockers: [], acceptanceGap: "" });
    continue;
  }

  // Test và typecheck trên commit đã ghim; kết quả tính từ exit code, không tin lời tóm tắt.
  const tested = await agent(
    `Chạy test và typecheck trên commit ${attempt.commit.sha} (HEAD hiện tại phải là nó: git rev-parse HEAD; headSha = kết quả). Không sửa tệp, không commit. ${commands}\n` +
    `Mỗi kiểm tra (name "test" hoặc "typecheck") trả command thật đã chạy, ran, exitCode và output thô (đuôi đủ để thấy kết quả và các lỗi; không rút gọn thành "ok"). Kiểm tra không có lệnh trong repo thì ran=false. Không chạy lane dùng tài nguyên độc quyền ngoài test/typecheck. Che secret thành <REDACTED>.`,
    { ...select(tester), agentType: "verifier", label: `Test vòng ${round}`, phase: "Vòng triển khai", schema: testSchema,
      excludedProvider: implementerProviderUsed, excludedModel: implementerModelUsed, includeProvider: true },
  );
  const testSameProvider = Boolean(tested) && tested.provider === implementerProviderUsed;
  const testResult = tested?.value;
  const ran = testResult?.checks.filter(({ ran: did }) => did) ?? [];
  const testFailures = [];
  if (!testResult) testFailures.push("Agent test lỗi hoặc không trả đúng schema.");
  else {
    if (testResult.headSha !== attempt.commit.sha) testFailures.push(`Test chạy trên ${testResult.headSha || "(không rõ)"} thay vì commit ${attempt.commit.sha}.`);
    if (!ran.some(({ name }) => name === "test")) testFailures.push("Chưa chạy test nào.");
    if (check.typecheckCommand.trim() && !ran.some(({ name }) => name === "typecheck")) testFailures.push(`Repo có typecheck (${check.typecheckCommand}) nhưng chưa chạy.`);
    for (const check2 of ran.filter(({ exitCode }) => exitCode !== 0)) testFailures.push(`${check2.name} đỏ (exit ${check2.exitCode}): ${check2.command}\n${check2.output.slice(-1500)}`);
  }
  const round_ = { round, status: "tested", commit: attempt.commit, summary: attempt.summary, changedFiles: attempt.changedFiles, proofLevel: attempt.proofLevel, testFailures, checks: testResult?.checks ?? [], blockers: [], acceptanceGap: "", testSameProvider };
  if (testFailures.length) { rounds.push(round_); continue; }

  // Review chỉ khi test xanh; phạm vi là dải commit base..commit, không phải working tree.
  const reviewed = await agent(
    `Review theo phạm vi commit, không đọc working tree. Dải: ${base}..${attempt.commit.sha}. Diff: git diff --merge-base ${base} ${attempt.commit.sha}; xem tệp bằng git show ${attempt.commit.sha}:<đường dẫn>. headSha = commit bạn review.\n` +
    `Việc: ${task}\nTiêu chí nghiệm thu:\n- ${acceptance}${decisionsBlock}\n` +
    `Tìm lỗi hành vi, regression, lỗ hổng bảo mật, tiêu chí nghiệm thu thiếu/sai, test yếu (assertion nới, mock mất phần cần kiểm). Mỗi finding cần tệp:dòng, điều kiện xảy ra và bằng chứng; thiếu thì không báo. severity Critical/High chỉ cho lỗi chặn merge. acceptanceMet=true chỉ khi từng tiêu chí có test hoặc bằng chứng; thiếu thì acceptanceNotes nêu tiêu chí nào. Quyết định của người dùng (nếu có) thắng tiêu chí gốc khi hai bên khác nhau. sensitive=true (kèm sensitiveReason) nếu code đổi là auth, tiền, state machine hoặc security.\n` +
    (previous?.blockers.length ? `Vòng trước báo các finding sau; xác nhận đã sửa hay chưa, không lặp lại finding đã sửa:\n${previous.blockers.map((f) => `- ${f.id} ${f.location}: ${f.issue}`).join("\n")}\n` : "") +
    `Không sửa tệp. Chi tiết: read_agent_reference agent "code-reviewer".`,
    { ...select(reviewer), agentType: "code-reviewer", label: `Review vòng ${round}`, phase: "Vòng triển khai", schema: reviewSchema,
      excludedProvider: implementerProviderUsed, excludedModel: implementerModelUsed, includeProvider: true },
  );
  const reviewSameProvider = Boolean(reviewed) && reviewed.provider === implementerProviderUsed;
  if (!reviewed) {
    rounds.push({ ...round_, testFailures: ["Review lỗi hoặc không trả đúng schema; chưa thể dừng khi chưa review."] });
    continue;
  }
  const review = reviewed.value;
  const blockers = review.findings.filter(({ severity: level }) => level === "Critical" || level === "High");
  const acceptanceGap = review.acceptanceMet ? "" : review.acceptanceNotes || "Reviewer báo tiêu chí nghiệm thu chưa đủ.";
  const entry = { ...round_, blockers, acceptanceGap, reviewHead: review.headSha, otherFindings: review.findings.filter((f) => !blockers.includes(f)), reviewSameProvider };
  rounds.push(entry);
  // Reviewer xác định nhạy cảm mà writer chưa có mutation proof: không nhận, buộc vòng sau làm L3.
  const needsMutation = review.sensitive && !attempt.sensitive && !(attempt.mutation.done && attempt.mutation.restored);
  if (needsMutation) {
    forceSensitive = review.sensitiveReason || "reviewer";
    entry.testFailures = [`Reviewer báo phần nhạy cảm (${forceSensitive}) nhưng thiếu bằng chứng MUTATE→RED→RESTORE→GREEN.`];
  } else if (review.headSha === attempt.commit.sha && !blockers.length && !acceptanceGap) final = entry;
  else if (review.headSha !== attempt.commit.sha) entry.testFailures = [`Review chạy trên ${review.headSha || "(không rõ)"} thay vì commit ${attempt.commit.sha}.`];
}

if (!final) {
  return needsDecision(
    [{
      id: "impl-rounds",
      question: `Đã ${maxRounds} vòng mà chưa đạt (test xanh và không còn finding Critical/High). Tiếp tục theo hướng khác, nới/làm rõ tiêu chí nghiệm thu, hay dừng và giữ các commit hiện có?`,
    }],
    { step: "rounds", base, rounds: rounds.map(({ round, status, failure, commit, testFailures, blockers, acceptanceGap }) => ({ round, status, failure, commit, testFailures, blockers, acceptanceGap })) },
  );
}

const unknownRisk = [];
if (rounds.length > 1) unknownRisk.push(`${rounds.length - 1} vòng trước chưa đạt trước khi vòng ${final.round} được nhận.`);
if (final.testSameProvider) unknownRisk.push(`Test chạy cùng provider với implementer (${implementerProviderUsed}).`);
if (final.reviewSameProvider) unknownRisk.push(`Review cùng provider với implementer (${implementerProviderUsed}): provider khác không khả dụng.`);
if (final.otherFindings.length) unknownRisk.push(`${final.otherFindings.length} finding Medium/Low chưa xử lý (không chặn).`);
unknownRisk.push("Finding review Critical/High không qua verifier thứ hai; typecheck có thể không tồn tại trong repo (xem verification.checks).");
return {
  status: "done",
  outcome: "complete",
  candidate: { sha: final.commit.sha, base, branch: final.commit.branch || check.branch },
  scope: { changedFiles: final.changedFiles, range: `${base}..${final.commit.sha}`, rounds: rounds.length },
  verification: {
    proofLevel: final.proofLevel,
    checks: final.checks,
    review: { blockers: final.blockers, otherFindings: final.otherFindings },
    stoppedBecause: "test xanh và không còn finding Critical/High ở vòng " + final.round,
  },
  unknownRisk,
  ownership: { state: "released", reason: "Writer đã commit, không push; Main nghiệm thu." },
};
