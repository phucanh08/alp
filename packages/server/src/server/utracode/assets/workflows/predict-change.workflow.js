export const meta = {
  name: "Dự đoán tác động thay đổi",
  description: "Năm persona độc lập (kiến trúc, security, hiệu năng, UX/DX, vận hành) đánh giá một đề xuất trước khi code, chạy theo batch 4 + 1 và không thấy kết quả của nhau; gom đồng thuận và xung đột, debate khi có xung đột, rồi trả verdict GO/CAUTION/STOP. Quá mơ hồ thì cần quyết định.",
  phases: [
    { title: "Kiểm tra đề xuất", detail: "Đọc đề xuất, chốt có đánh giá được không" },
    { title: "Persona độc lập", detail: "Batch 4 + 1, chỉ đọc, không thấy nhau" },
    { title: "Gom và debate", detail: "Đồng thuận, xung đột, một vòng debate giữa persona liên quan" },
    { title: "Verdict" },
  ],
};

// args: { proposal (bắt buộc: văn bản hoặc đường dẫn plan), files?, decisions?, analyst? }
// - analyst: { provider, model, effort } ghi đè agent phân tích (persona, debate, tổng hợp). Mặc định agent planner (chỉ đọc).
// - Đề xuất quá mơ hồ → { status: "needs_decision", questions }; chạy tiếp bằng resumeFromRunId + args.decisions (id bắt đầu "predict-").
// Không persona nào nhận kết quả của persona khác trước khi nộp: prompt của bước persona chỉ có đề xuất và persona của chính nó.

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const bool = { type: "boolean" };
const strings = { type: "array", items: string };
const severity = { type: "string", enum: ["Critical", "High", "Medium", "Low"] };
const stance = { type: "string", enum: ["support", "concerns", "oppose"] };

const personas = [
  { id: "architecture", name: "Kiến trúc", focus: "thiết kế hệ thống, coupling, khả năng mở rộng, đường rút lui" },
  { id: "security", name: "Security", focus: "bề mặt tấn công, dữ liệu bị lộ, biên xác thực/phân quyền" },
  { id: "performance", name: "Hiệu năng", focus: "độ trễ, bộ nhớ, truy vấn (N+1), kích thước bundle, điểm nghẽn khi tải tăng" },
  { id: "ux-dx", name: "UX/DX", focus: "trải nghiệm người dùng và lập trình viên, trạng thái lỗi, truy cập, chi phí migration" },
  { id: "operations", name: "Vận hành/độ tin cậy", focus: "triển khai, rollback, quan sát (log/metric), chế độ hỏng một phần, phục hồi" },
];

const checkSchema = object({
  ok: bool,
  evaluable: bool,
  title: string,
  proposalText: string,
  sourcePath: string,
  affectedFiles: strings,
  missing: strings,
  reason: string,
});
const personaSchema = object({
  persona: string,
  evaluable: bool,
  missing: string,
  stance,
  blocker: bool,
  blockerReason: string,
  summary: string,
  assumptions: strings,
  risks: {
    type: "array",
    items: object({ id: string, severity, risk: string, evidence: string, mitigation: string }),
  },
});
const synthesisSchema = object({
  agreements: strings,
  conflicts: {
    type: "array",
    items: object({
      id: string,
      topic: string,
      personas: strings,
      positions: { type: "array", items: object({ persona: string, position: string }) },
    }),
  },
});
const debateSchema = object({
  conflictId: string,
  persona: string,
  action: { type: "string", enum: ["maintain", "concede", "compromise"] },
  position: string,
  newEvidence: string,
  stillBlocker: bool,
});
const verdictSchema = object({
  verdict: { type: "string", enum: ["GO", "CAUTION", "STOP"] },
  reason: string,
  topRisks: {
    type: "array",
    items: object({ risk: string, severity, mitigation: string }),
  },
  recommendations: strings,
  resolutions: { type: "array", items: object({ conflictId: string, resolution: string, resolved: bool }) },
});

const proposal = args?.proposal;
if (typeof proposal !== "string" || !proposal.trim()) throw new Error("args.proposal bắt buộc: văn bản đề xuất hoặc đường dẫn tới plan.");
const files = args?.files;
if (files !== undefined && typeof files !== "string") throw new Error("args.files phải là chuỗi (đường dẫn hoặc glob vùng bị ảnh hưởng).");
const decisions = args?.decisions;
if (decisions !== undefined && (typeof decisions !== "object" || decisions === null || Array.isArray(decisions))) {
  throw new Error("args.decisions phải là object { <id câu hỏi>: <câu trả lời> }.");
}
const analyst = args?.analyst;
const select = { provider: analyst?.provider, model: analyst?.model, effort: analyst?.effort };
const decisionText = Object.entries(decisions ?? {}).filter(([id]) => id.startsWith("predict-"));
const decisionsBlock = decisionText.length
  ? `\nQuyết định của người dùng (đã trả lời cho lần chạy trước):\n${decisionText.map(([id, answer]) => `- ${id}: ${String(answer)}`).join("\n")}`
  : "";
const needsDecision = (questions, context) => ({ status: "needs_decision", questions, context });
const rankSeverity = { Critical: 0, High: 1, Medium: 2, Low: 3 };
const maxConflicts = 3;

// Bước 1: kiểm tra sớm, không tốn ngân sách persona nếu đề xuất không đánh giá được.
phase("Kiểm tra đề xuất");
const check = await agent(
  `Chỉ đọc, không sửa tệp. Chuẩn bị một đề xuất thay đổi để đánh giá.\nĐề xuất (văn bản hoặc đường dẫn tệp/plan; nếu là đường dẫn thì đọc nó và các phase liên quan):\n${proposal}\n` +
  (files ? `Vùng code bị ảnh hưởng do bên gọi chỉ định: ${files}\n` : "") + decisionsBlock + `\n` +
  `1. proposalText: đề xuất đã chuẩn hoá, đủ để người khác đánh giá không cần hỏi lại (mục tiêu, cách làm, phạm vi); sourcePath là đường dẫn nếu đề xuất là tệp.\n` +
  `2. affectedFiles: tệp/thư mục trong repo mà thay đổi sẽ chạm tới (grep vùng liên quan), tối đa 30.\n` +
  `3. evaluable=false khi đề xuất quá mơ hồ để đánh giá được (không nêu rõ làm gì, không rõ mục tiêu hoặc phạm vi), hoặc đường dẫn không đọc được. missing liệt kê từng thông tin cần bổ sung dưới dạng câu hỏi. Không tự đoán ý định.\n` +
  `ok=false chỉ khi không đọc được đề xuất; reason nói rõ.`,
  { ...select, agentType: "explorer", label: "Kiểm tra đề xuất", phase: "Kiểm tra đề xuất", schema: checkSchema },
);
if (!check) return needsDecision(
  [{ id: "predict-retry", question: "Bước kiểm tra đề xuất lỗi hoặc không trả đúng schema. Chạy lại, hay cung cấp đề xuất rõ hơn?" }],
  { step: "check" },
);
if (!check.ok || !check.evaluable || !check.proposalText.trim()) {
  return needsDecision(
    (check.missing.length ? check.missing : [check.reason || "Đề xuất quá mơ hồ để đánh giá."]).map((question, index) => ({ id: `predict-clarify-${index + 1}`, question })),
    { step: "check", title: check.title, reason: check.reason },
  );
}

// Bước 2: năm persona độc lập, batch 4 + 1.
phase("Persona độc lập");
const personaPrompt = (persona) =>
  `Bạn là persona "${persona.name}" (trọng tâm: ${persona.focus}). Đánh giá độc lập đề xuất sau; bạn không biết và không được đoán ý kiến của persona khác. Chỉ đọc repo, không sửa tệp.\n` +
  `Đề xuất: ${check.title}\n${check.proposalText}\n` +
  (check.affectedFiles.length ? `Vùng bị ảnh hưởng: ${check.affectedFiles.join(", ")}\n` : "") +
  `Làm theo mục "Cách làm cho mỗi persona" trong predict-personas.md (read_agent_reference agent "planner"). ` +
  `persona="${persona.id}". evaluable=false (kèm missing) nếu không đủ thông tin để đánh giá từ góc nhìn của bạn. blocker=true chỉ khi vấn đề không có giảm thiểu khả thi (blockerReason nêu lý do). Mỗi rủi ro cần bằng chứng cụ thể và giảm thiểu.`;
const runPersona = (persona) => () => agent(
  personaPrompt(persona),
  { ...select, agentType: "planner", label: `Persona ${persona.name}`, phase: "Persona độc lập", schema: personaSchema },
);
const firstBatch = await parallel(personas.slice(0, 4).map(runPersona));
const secondBatch = await parallel(personas.slice(4).map(runPersona));
const opinions = [...firstBatch, ...secondBatch].map((value, index) => value && { ...value, persona: personas[index].id });
const valid = opinions.filter(Boolean);
const failedPersonas = personas.filter((_, index) => !opinions[index]).map(({ id }) => id);
if (failedPersonas.length) log(`Persona lỗi hoặc không trả đúng schema: ${failedPersonas.join(", ")}.`);
const notEvaluable = valid.filter((opinion) => !opinion.evaluable);
if (valid.length < 3 || notEvaluable.length >= 3) {
  const questions = [...new Set(notEvaluable.map(({ missing }) => missing).filter((text) => text.trim()))]
    .map((question, index) => ({ id: `predict-info-${index + 1}`, question }))
    .concat(valid.length < 3 ? [{ id: "predict-retry", question: `Chỉ ${valid.length}/5 persona trả được kết quả. Chạy lại?` }] : []);
  if (!questions.length) questions.push({ id: "predict-info-1", question: "Ba persona trở lên không đánh giá được đề xuất mà không nêu thiếu gì. Bổ sung mục tiêu, phạm vi và cách làm?" });
  return needsDecision(
    questions,
    { step: "personas", notEvaluable: notEvaluable.map(({ persona }) => persona), failed: failedPersonas },
  );
}
const active = valid.filter((opinion) => opinion.evaluable);

// Bước 3: gom đồng thuận và xung đột; debate một vòng nếu có xung đột.
phase("Gom và debate");
const opinionsJson = JSON.stringify(active.map(({ persona, stance: s, blocker, blockerReason, summary, assumptions, risks }) => ({ persona, stance: s, blocker, blockerReason, summary, assumptions, risks })));
const synthesis = await agent(
  `Gom ý kiến độc lập của các persona về đề xuất "${check.title}".\n` +
  `agreements: điểm từ 4 persona trở lên (hoặc tất cả persona có mặt) cùng đồng ý. conflicts: bất đồng có ý nghĩa về cùng một chủ đề (một bên blocker/oppose, bên kia support, hoặc đánh giá mức độ trái ngược), mỗi conflict có id "C1", "C2"..., personas liên quan và lập trường từng bên (không thêm ý mới của bạn). Tối đa ${maxConflicts} conflict quan trọng nhất.\n${opinionsJson}`,
  { ...select, agentType: "planner", label: "Gom đồng thuận và xung đột", phase: "Gom và debate", schema: synthesisSchema },
);
const conflicts = (synthesis?.conflicts ?? []).slice(0, maxConflicts)
  .map((conflict) => ({ ...conflict, personas: conflict.personas.filter((id) => active.some((opinion) => opinion.persona === id)) }))
  .filter((conflict) => conflict.personas.length >= 2);
if (!synthesis) log("Bước gom ý kiến lỗi; verdict dựa trực tiếp trên ý kiến từng persona, không có debate.");
let debates = [];
if (conflicts.length) {
  const jobs = conflicts.flatMap((conflict) => conflict.personas.map((id) => () => agent(
    `Debate (một vòng) cho xung đột ${conflict.id}: ${conflict.topic}. Bạn là persona "${personas.find((p) => p.id === id).name}" (persona="${id}", conflictId="${conflict.id}").\n` +
    `Đề xuất: ${check.title}\n${check.proposalText}\n` +
    `Lập trường ban đầu của bạn: ${conflict.positions.find((p) => p.persona === id)?.position ?? "(không ghi)"}\n` +
    `Lập trường của bên kia:\n${conflict.positions.filter((p) => p.persona !== id).map((p) => `- ${p.persona}: ${p.position}`).join("\n")}\n` +
    `Chọn action: maintain (giữ nguyên), concede (nhượng bộ) hoặc compromise (thoả hiệp, nêu điều kiện). Chỉ đổi lập trường khi có bằng chứng mới (newEvidence, trích tệp:dòng nếu có); không đổi chỉ vì bên kia nói. stillBlocker=true nếu sau debate vẫn coi là không có giảm thiểu khả thi. Chỉ đọc repo.`,
    { ...select, agentType: "planner", label: `Debate ${conflict.id} ${personas.find((p) => p.id === id).name}`, phase: "Gom và debate", schema: debateSchema },
  )));
  // Chuẩn hoá persona và conflictId từ closure, không tin chuỗi agent tự ghi.
  const keys = conflicts.flatMap((conflict) => conflict.personas.map((id) => ({ persona: id, conflictId: conflict.id })));
  debates = (await parallel(jobs)).map((debate, index) => debate && { ...debate, ...keys[index] }).filter(Boolean);
}

// Bước 4: verdict. Agent đề xuất; script áp sàn tất định để verdict không nhẹ hơn bằng chứng.
phase("Verdict");
const final = await agent(
  `Chốt verdict cho đề xuất "${check.title}": GO (không blocker, không rủi ro High trở lên chưa giảm thiểu), CAUTION (có lo ngại nhưng đã có giảm thiểu), STOP (còn blocker chưa giải quyết hoặc giả định nền sai). Nêu lý do ngắn, tối đa 5 rủi ro chính kèm giảm thiểu và các khuyến nghị có thứ tự.\n` +
  `Ý kiến persona:\n${opinionsJson}\n` +
  `Đồng thuận: ${JSON.stringify(synthesis?.agreements ?? [])}\nXung đột: ${JSON.stringify(conflicts)}\nKết quả debate: ${JSON.stringify(debates)}\n` +
  `resolutions: mỗi conflict một dòng, resolved=true chỉ khi debate hoặc bằng chứng giải quyết được bất đồng.`,
  { ...select, agentType: "planner", label: "Chốt verdict", phase: "Verdict", schema: verdictSchema },
);
if (!final) return { status: "failed", reason: "Bước chốt verdict lỗi hoặc không trả đúng schema: chưa có verdict, không coi là GO." };

const order = { GO: 0, CAUTION: 1, STOP: 2 };
const resolved = (conflictId) => final.resolutions.some((r) => r.conflictId === conflictId && r.resolved);
const blockersLeft = active.filter((opinion) => {
  if (!opinion.blocker) return false;
  const own = debates.filter((d) => d.persona === opinion.persona);
  // Blocker được gỡ chỉ khi persona đó từng tham gia debate, không còn coi là blocker và mọi xung đột của nó được giải quyết.
  if (!own.length) return true;
  return own.some((d) => d.stillBlocker || !resolved(d.conflictId));
});
const risks = active.flatMap((opinion) => opinion.risks);
let floor = "GO";
const floorReasons = [];
if (blockersLeft.length) { floor = "STOP"; floorReasons.push(`Blocker chưa giải quyết: ${blockersLeft.map(({ persona }) => persona).join(", ")}.`); }
else if (risks.some(({ severity: level }) => rankSeverity[level] <= rankSeverity.High) || active.some(({ stance: s }) => s === "oppose")) {
  floor = "CAUTION"; floorReasons.push("Có rủi ro High trở lên hoặc persona phản đối.");
} else if (active.some(({ stance: s }) => s === "concerns")) { floor = "CAUTION"; floorReasons.push("Có persona nêu lo ngại."); }
const verdict = order[final.verdict] >= order[floor] ? final.verdict : floor;
if (verdict !== final.verdict) log(`Verdict nâng từ ${final.verdict} lên ${verdict}: ${floorReasons.join(" ")}`);

const unknownRisk = [];
if (failedPersonas.length) unknownRisk.push(`Persona không có kết quả: ${failedPersonas.join(", ")}.`);
if (notEvaluable.length) unknownRisk.push(`Persona không đánh giá được: ${notEvaluable.map(({ persona, missing }) => `${persona} (${missing})`).join("; ")}.`);
if (!synthesis) unknownRisk.push("Bước gom ý kiến lỗi, không có debate.");
if (final.resolutions.some(({ resolved: r }) => !r)) unknownRisk.push("Còn xung đột chưa giải quyết sau debate.");
unknownRisk.push("Đánh giá dựa trên đọc code và lập luận, không chạy thử đề xuất.");

return {
  status: "done",
  outcome: failedPersonas.length || notEvaluable.length ? "partial" : "complete",
  candidate: { type: "report", title: check.title, source: check.sourcePath || "args.proposal" },
  scope: { affectedFiles: check.affectedFiles, personas: active.map(({ persona }) => persona), debatedConflicts: conflicts.map(({ id }) => id) },
  verification: {
    verdict,
    reason: floorReasons.length && verdict !== final.verdict ? `${final.reason} (${floorReasons.join(" ")})` : final.reason,
    topRisks: final.topRisks,
    recommendations: final.recommendations,
    agreements: synthesis?.agreements ?? [],
    conflicts: conflicts.map((conflict) => ({ ...conflict, resolution: final.resolutions.find((r) => r.conflictId === conflict.id) ?? null })),
    debates,
    personas: active.map(({ persona, stance: s, blocker, summary }) => ({ persona, stance: s, blocker, summary })),
  },
  unknownRisk,
  ownership: { state: "released", reason: "Chỉ đọc, không sửa tệp, không commit. Dùng khuyến nghị làm ràng buộc cho plan-changes hoặc implement-feature." },
};
