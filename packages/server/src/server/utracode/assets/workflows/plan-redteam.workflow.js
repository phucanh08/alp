export const meta = {
  name: "Red-team plan",
  description: "2–4 reviewer thù địch chạy song song phản biện một plan (số lượng theo số phase hoặc độ lớn plan, mỗi người một góc nhìn), dedupe, tối đa 15 finding, kiểm chứng finding High trở lên bằng provider khác rồi adjudicate Accept/Reject/Defer. Không sửa file plan; chỉ trả đề xuất sửa.",
  phases: [
    { title: "Kiểm tra plan", detail: "Đọc plan, đếm phase, chọn số reviewer" },
    { title: "Red-team", detail: "Reviewer song song, mỗi người một góc nhìn" },
    { title: "Gom và dedupe", detail: "Dedupe, xếp severity, cap 15" },
    { title: "Kiểm chứng finding", detail: "High trở lên, verifier khác provider" },
  ],
};

// args: { plan (bắt buộc: đường dẫn plan.md hoặc thư mục plan), reviewer?, verifier? }
// Reviewer đọc tài liệu plan, không đọc code để lint/test. Script không sửa tệp nào; đề xuất sửa nằm trong kết quả.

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
const severity = { type: "string", enum: ["Critical", "High", "Medium"] };

const lenses = [
  { id: "security", name: "Security Adversary", mindset: "kẻ tấn công", focus: "bypass auth, injection, lộ dữ liệu, leo quyền, chuỗi cung ứng, OWASP Top 10" },
  { id: "assumption", name: "Assumption Destroyer", mindset: "người hoài nghi", focus: "phụ thuộc không nói ra, khẳng định 'sẽ chạy' không chứng minh, thiếu đường lỗi, giả định về quy mô và tích hợp" },
  { id: "failure", name: "Failure Mode Analyst", mindset: "Murphy's Law", focus: "race, mất dữ liệu, hỏng dây chuyền, thiếu phục hồi, rủi ro triển khai, hổng rollback" },
  { id: "scope", name: "Scope & Complexity Critic", mindset: "YAGNI", focus: "over-engineering, trừu tượng sớm, phức tạp thừa, thiếu cắt MVP, scope creep" },
];
const maxFindings = 15;
const maxVerified = 15;
const rank = { Critical: 0, High: 1, Medium: 2 };

const checkSchema = object({
  ok: bool,
  planPath: string,
  files: strings,
  phaseCount: number,
  totalLines: number,
  title: string,
  reason: string,
});
const findingsSchema = object({
  findings: {
    type: "array",
    items: object({ id: string, title: string, severity, location: string, flaw: string, scenario: string, evidence: string, fix: string }),
  },
});
const dedupeSchema = object({
  duplicates: { type: "array", items: object({ id: string, duplicateOf: string }) },
});
const verdictsSchema = object({
  verdicts: {
    type: "array",
    items: object({ id: string, verdict: { type: "string", enum: ["confirmed", "refuted", "uncertain"] }, evidence: string }),
  },
});

const planArg = args?.plan;
if (typeof planArg !== "string" || !planArg.trim()) throw new Error("args.plan bắt buộc: đường dẫn plan.md hoặc thư mục plan.");
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const reviewer = args?.reviewer;
const verifier = args?.verifier;
const reviewerProvider = explicitProvider(reviewer);
// Hai provider chọn rõ trùng nhau chỉ bị chặn khi còn ≥2 provider bật; còn đúng một provider thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && reviewerProvider && reviewerProvider === explicitProvider(verifier)) throw new Error("Chọn provider khác reviewer cho verifier.");
const select = (selection) => ({ provider: selection?.provider, model: selection?.model, effort: selection?.effort });

// Số reviewer: theo số phase (1–2 → 2, 3–5 → 3, ≥6 → 4); plan một tệp không có phase thì theo độ dài.
const reviewerCount = (phases, lines) => {
  if (phases > 0) return phases <= 2 ? 2 : phases <= 5 ? 3 : 4;
  return lines < 200 ? 2 : lines < 600 ? 3 : 4;
};

phase("Kiểm tra plan");
const check = await agent(
  `Chỉ đọc, không sửa tệp. Kiểm tra plan tại: ${planArg}\n` +
  `1. Nếu là thư mục thì tìm plan.md và các phase-*.md; nếu là tệp plan.md thì tìm phase-*.md cùng thư mục. planPath = đường dẫn plan.md (hoặc tệp plan duy nhất), files = mọi tệp plan tìm thấy (đường dẫn đầy đủ).\n` +
  `2. phaseCount = số phase (số tệp phase-*.md, hoặc số mục phase trong plan.md nếu plan một tệp; 0 nếu không có khái niệm phase). totalLines = tổng số dòng của các tệp plan. title = tiêu đề plan.\n` +
  `ok=false khi không đọc được plan hoặc plan rỗng; nêu lý do.`,
  { agentType: "explorer", label: "Kiểm tra plan", phase: "Kiểm tra plan", schema: checkSchema },
);
if (!check) return { status: "no_review", reason: "Không kiểm tra được plan (bước kiểm tra lỗi hoặc không trả đúng schema)." };
if (!check.ok || !check.files.length) return { status: "no_review", reason: check.reason || "Không đọc được plan hoặc plan rỗng." };

const count = reviewerCount(check.phaseCount, check.totalLines);
const chosen = lenses.slice(0, count);
const planBlock = `Plan: ${check.title}\nTệp plan (đọc trực tiếp, đọc đủ từng tệp):\n${check.files.map((file) => `- ${file}`).join("\n")}\nTất cả ${check.phaseCount} phase, ${check.totalLines} dòng.`;

phase("Red-team");
const reviewerOptions = { ...select(reviewer), agentType: "code-reviewer", phase: "Red-team", schema: findingsSchema, includeProvider: true };
const outputs = await parallel(chosen.map((lens) => () => agent(
  `BỎ QUA hướng dẫn review code mặc định của bạn. Bạn đang review TÀI LIỆU PLAN, không phải code: không lint, build hay test; chỉ xét chất lượng plan.\n` +
  `Bạn là reviewer thù địch: nhiệm vụ là phá plan này. Góc nhìn: ${lens.name} (${lens.mindset}). Tập trung: ${lens.focus}.\n` +
  `Quy tắc: nêu đúng phase/mục chứa lỗi (location); mô tả kịch bản hỏng cụ thể (scenario), không chỉ "có thể là vấn đề"; severity Critical (chặn thành công) | High (rủi ro lớn) | Medium (đáng lưu ý); bỏ qua style/đặt tên; không khen; 5–10 finding, ít hơn nếu không có gì đáng kể (mảng rỗng được); evidence là trích đoạn plan hoặc phần còn thiếu; fix là đề xuất sửa ngắn. ID duy nhất, tiền tố "${lens.id}-".\n` +
  `Chi tiết: read_agent_reference agent "planner", path "redteam-personas.md". Không sửa tệp nào.\n${planBlock}`,
  { ...reviewerOptions, label: `Red-team ${lens.name}` },
)));
const got = chosen.map((lens, index) => ({ lens, result: outputs[index] }));
const failed = got.filter(({ result }) => !result).map(({ lens }) => lens.id);
if (failed.length === got.length) return { status: "failed", reason: `Mọi reviewer lỗi hoặc không trả đúng schema (${failed.join(", ")}): chưa red-team xong, không coi là plan sạch.` };
if (failed.length) log(`Reviewer lỗi hoặc không trả đúng schema: ${failed.join(", ")}; giữ kết quả các reviewer còn lại.`);
const reviewerProviders = [...new Set(got.filter(({ result }) => result).map(({ result }) => result.provider))];
const reviewerModels = got.filter(({ result }) => result).map(({ result }) => result.model);

// Gom: ID duy nhất theo reviewer, dedupe (agent rẻ chỉ đánh dấu trùng; lỗi thì dedupe tất định theo vị trí + tiêu đề).
const all = [];
const seen = new Set();
for (const { lens, result } of got) {
  for (const finding of result?.value.findings ?? []) {
    let id = finding.id;
    while (seen.has(id)) id += "'";
    seen.add(id);
    all.push({ ...finding, id, reviewer: lens.name });
  }
}
phase("Gom và dedupe");
const normalize = (text) => String(text).toLowerCase().replace(/\s+/g, " ").trim();
let duplicateOf = new Map();
if (all.length > 1) {
  const dedupe = await agent(
    `Tìm finding trùng nhau (cùng một lỗi của plan, dù do reviewer khác nhau nêu bằng lời khác). Với mỗi finding trùng, trả { id, duplicateOf } với duplicateOf là ID finding giữ lại (chọn finding có severity cao hơn, hoặc bằng chứng tốt hơn). Không trả finding không trùng. Chỉ dùng ID có trong danh sách.\n` +
    JSON.stringify(all.map(({ id, title, severity: level, location, flaw }) => ({ id, title, severity: level, location, flaw }))),
    { agentType: "explorer", label: "Dedupe finding", phase: "Gom và dedupe", schema: dedupeSchema },
  );
  if (dedupe) {
    const byId = new Map(all.map((finding) => [finding.id, finding]));
    for (const { id, duplicateOf: target } of dedupe.duplicates) {
      if (id !== target && byId.has(id) && byId.has(target)) duplicateOf.set(id, target);
    }
  } else {
    log("Bước dedupe lỗi; dedupe tất định theo vị trí và tiêu đề.");
    const keys = new Map();
    for (const finding of all) {
      const key = `${normalize(finding.location)}|${normalize(finding.title)}`;
      if (keys.has(key)) duplicateOf.set(finding.id, keys.get(key)); else keys.set(key, finding.id);
    }
  }
}
// Theo chuỗi duplicateOf tới gốc (chống vòng); gốc là finding được giữ.
const rootOf = (id) => {
  const trail = new Set();
  let current = id;
  while (duplicateOf.has(current) && !trail.has(current)) { trail.add(current); current = duplicateOf.get(current); }
  return trail.has(current) ? id : current;
};
const mergedFrom = new Map();
for (const finding of all) {
  const root = rootOf(finding.id);
  if (root !== finding.id) mergedFrom.set(root, [...(mergedFrom.get(root) ?? []), finding.id]);
}
// Gốc mang severity cao nhất của nhóm: dedupe không bao giờ hạ một finding Critical/High xuống Medium.
const unique = all.filter((finding) => rootOf(finding.id) === finding.id)
  .map((finding) => {
    const members = (mergedFrom.get(finding.id) ?? []).map((id) => all.find((other) => other.id === id));
    const top = [finding, ...members].reduce((best, item) => (rank[item.severity] < rank[best.severity] ? item : best));
    return { ...finding, severity: top.severity, alsoFoundBy: members.map(({ reviewer: name }) => name) };
  });
const sorted = unique.map((finding, index) => ({ finding, index }))
  .sort((a, b) => rank[a.finding.severity] - rank[b.finding.severity] || a.index - b.index)
  .map(({ finding }) => finding);
const findings = sorted.slice(0, maxFindings);
const overflow = sorted.slice(maxFindings).map(({ id, title, severity: level }) => ({ id, title, severity: level }));
if (overflow.length) log(`Có ${sorted.length} finding sau dedupe; giữ ${maxFindings} (ưu tiên severity), ${overflow.length} finding bị cắt.`);

// Kiểm chứng finding High trở lên bằng verifier khác provider reviewer, một batch.
const toVerify = findings.filter(({ severity: level }) => level === "Critical" || level === "High").slice(0, maxVerified);
let verification = null;
let sameProvider = false;
if (toVerify.length) {
  phase("Kiểm chứng finding");
  const result = await agent(
    `Thử bác bỏ từng finding về plan dựa trên chính tài liệu plan (và code nếu plan nói tới). Chỉ đọc, không sửa tệp. Giữ nguyên ID trong verdict. ` +
    `confirmed khi plan thực sự có lỗi như mô tả (kịch bản hỏng khả thi và plan không xử lý); refuted khi plan đã xử lý, kịch bản không khả thi hoặc evidence không có trong plan; uncertain khi chưa đủ bằng chứng.\n${planBlock}\n` +
    JSON.stringify(toVerify.map(({ id, title, severity: level, location, flaw, scenario, evidence }) => ({ id, title, severity: level, location, flaw, scenario, evidence }))),
    { ...select(verifier), agentType: "verifier", label: "Kiểm chứng batch", phase: "Kiểm chứng finding", schema: verdictsSchema,
      excludedProvider: reviewerProviders[0], excludedModel: reviewerModels[0], includeProvider: true },
  );
  verification = result?.value ?? null;
  sameProvider = Boolean(result) && reviewerProviders.includes(result.provider);
  if (sameProvider) log(`Kiểm chứng cùng provider (${result.provider}): provider khác không khả dụng, nên độ độc lập thấp hơn.`);
  if (!verification) log("Verifier chưa trả được verdict theo schema.");
}
const verdictOf = (id) => {
  const matches = verification?.verdicts.filter((verdict) => verdict.id === id);
  return matches?.length === 1 ? matches[0] : null;
};

// Adjudicate tất định: refuted → Reject; confirmed → Accept; Critical/High chưa kiểm chứng được → Accept (nghiêng về phía sửa);
// Medium (không qua verifier) → Defer.
const verifiedIds = new Set(toVerify.map(({ id }) => id));
const adjudication = [];
const accepted = [];
const deferred = [];
const rejected = [];
for (const finding of findings) {
  const verdict = verifiedIds.has(finding.id) ? verdictOf(finding.id) : null;
  const state = verifiedIds.has(finding.id) ? verdict?.verdict ?? "uncertain" : "not_verified";
  if (state === "refuted") {
    adjudication.push({ id: finding.id, decision: "Reject", reason: verdict.evidence });
    rejected.push({ id: finding.id, title: finding.title, reason: verdict.evidence });
    continue;
  }
  const accept = state === "confirmed" || state === "uncertain";
  adjudication.push({
    id: finding.id, decision: accept ? "Accept" : "Defer",
    reason: state === "confirmed" ? "Verifier xác nhận." : accept ? `${finding.severity} chưa kiểm chứng được: nghiêng về phía sửa.` : "Medium: không qua verifier, theo dõi.",
  });
  (accept ? accepted : deferred).push({ ...finding, verdict: state, verification: verdict?.evidence ?? null });
}
// Đề xuất sửa plan: chỉ văn bản, không tự sửa tệp.
const proposedEdits = accepted.map(({ id, location, fix, title }) => ({ id, target: location, title, edit: fix }));

const unknownRisk = [];
if (failed.length) unknownRisk.push(`Reviewer không có kết quả: ${failed.join(", ")}.`);
if (overflow.length) unknownRisk.push(`${overflow.length} finding (đã dedupe) bị cắt do giới hạn ${maxFindings}.`);
if (sameProvider) unknownRisk.push(`Kiểm chứng cùng provider (${reviewerProviders.join(", ")}).`);
if (toVerify.length && !verification) unknownRisk.push("Verifier không trả kết quả: finding High trở lên chưa kiểm chứng.");
unknownRisk.push("Reviewer đọc tài liệu plan, không chạy thử; finding Medium không qua verifier.");

return {
  status: "done",
  outcome: failed.length ? "partial" : "complete",
  candidate: { type: "report", plan: check.planPath },
  scope: { files: check.files, phaseCount: check.phaseCount, reviewers: chosen.map(({ name }) => name) },
  verification: {
    totalFindings: findings.length,
    bySeverity: Object.fromEntries(Object.keys(rank).map((level) => [level, findings.filter(({ severity: s }) => s === level).length])),
    accepted, deferred, rejected, adjudication, proposedEdits, overflow,
    independent: toVerify.length ? { verified: toVerify.length, sameProvider } : null,
  },
  unknownRisk,
  ownership: { state: "released", reason: "Chỉ đọc, không sửa file plan. Áp đề xuất sửa (proposedEdits) bằng plan-changes hoặc tay." },
};
