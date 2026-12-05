export const meta = {
  name: "Review và kiểm chứng diff",
  description: "Review các commit của nhánh so với base (mặc định main) theo hai trục tách riêng chạy song song (Spec và Chất lượng) cộng adversarial có scope gate, rồi kiểm chứng finding Medium trở lên trong một batch bằng provider khác và adjudicate Accept/Reject/Defer.",
  phases: [
    { title: "Kiểm tra phạm vi", detail: "Chỉ chạy khi không truyền args.scope" },
    { title: "Review diff", detail: "Spec, Chất lượng và adversarial chạy song song; không trộn hay xếp hạng lại giữa các trục" },
    { title: "Kiểm chứng finding" },
  ],
};

// args: { base?, scope?, spec?, adversarial?, reviewer?, verifier? }
// - spec: văn bản spec hoặc đường dẫn/issue. Không có spec (và commit không nhắc issue/plan) thì bỏ trục Spec, ghi "no spec".
// - adversarial: true/false ép chạy/bỏ; mặc định theo scope gate (≤2 tệp, ≤30 dòng, không auth/deps/schema thì bỏ).
//   Với args.scope tự cấp không có thống kê diff nên gate không đánh giá được: adversarial chỉ chạy khi args.adversarial=true.

const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const findingsSchema = object({
  findings: {
    type: "array",
    items: object({
      id: string,
      severity: { type: "string", enum: ["Critical", "High", "Medium", "Low"] },
      location: string,
      issue: string,
      evidence: string,
    }),
  },
});
const verdictsSchema = object({
  verdicts: {
    type: "array",
    items: object({
      id: string,
      verdict: { type: "string", enum: ["confirmed", "refuted", "uncertain"] },
      evidence: string,
    }),
  },
});

const number = { type: "number" };
const bool = { type: "boolean" };
const severity = { type: "string", enum: ["Critical", "High", "Medium", "Low"] };
const specFindingsSchema = object({
  specFound: bool,
  specSource: string,
  findings: {
    type: "array",
    items: object({
      id: string,
      kind: { type: "string", enum: ["MISSING", "EXTRA", "WRONG"] },
      severity,
      location: string,
      specQuote: string,
      issue: string,
      evidence: string,
    }),
  },
});
const adversarialSchema = object({
  findings: {
    type: "array",
    items: object({
      id: string,
      severity,
      category: { type: "string", enum: ["Security", "Assumption", "Failure", "Race", "Data", "Supply", "Observability"] },
      location: string,
      attack: string,
      impact: string,
      fix: string,
    }),
  },
});

const scopeSchema = object({
  ok: { type: "boolean" },
  base: string,
  mergeBase: string,
  head: string,
  commits: { type: "array", items: string },
  files: { type: "array", items: string },
  lines: number,
  sensitive: bool,
  sensitiveReason: string,
  specRefs: { type: "array", items: string },
  reason: string,
});
const specArg = args?.spec;
if (specArg !== undefined && typeof specArg !== "string") throw new Error("args.spec phải là chuỗi (văn bản spec, đường dẫn hoặc issue).");
const adversarialArg = args?.adversarial;
if (adversarialArg !== undefined && typeof adversarialArg !== "boolean") throw new Error("args.adversarial phải là true hoặc false.");
const reviewer = args?.reviewer;
const verifier = args?.verifier;
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const reviewerProvider = explicitProvider(reviewer);
// Hai provider chọn rõ trùng nhau chỉ bị chặn khi còn ≥2 provider bật; còn đúng một provider thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && reviewerProvider && reviewerProvider === explicitProvider(verifier)) {
  throw new Error("Chọn provider khác reviewer cho verifier.");
}

// Mặc định review theo commit: git diff --merge-base <base> + git log <base>..HEAD, không đọc working tree.
// Sandbox không chạy shell, nên một agent rẻ kiểm tra base, diff rỗng và ghim SHA trước khi gọi reviewer.
let scope = args?.scope;
let diffStats = null; // chỉ có khi bước kiểm tra phạm vi chạy
let specRefs = [];
if (scope === undefined) {
  const base = args?.base ?? "main";
  if (typeof base !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._\/@^~-]*$/.test(base) || base.includes("..")) {
    throw new Error("args.base phải là tên nhánh, tag hoặc SHA hợp lệ.");
  }
  phase("Kiểm tra phạm vi");
  const check = await agent(
    `Chỉ đọc, không sửa tệp. Kiểm tra phạm vi review theo commit so với base "${base}" bằng git:\n` +
    `1. git rev-parse --verify "${base}^{commit}" — không resolve được thì ok=false, nêu lý do.\n` +
    `2. git merge-base "${base}" HEAD — không có thì ok=false.\n` +
    `3. git diff --merge-base "${base}" HEAD --name-only và git log --oneline "${base}..HEAD". Diff rỗng (không có tệp đổi) thì ok=false, reason nói rõ không có gì để review.\n` +
    `4. git diff --merge-base "${base}" HEAD --numstat: lines = tổng dòng thêm + xoá. sensitive=true nếu diff đụng auth/phân quyền, crypto, dependency (package.json, lockfile), schema DB/migration, biến môi trường hoặc route API (sensitiveReason nói rõ; rỗng khi false).\n` +
    `5. specRefs: các tham chiếu issue/plan nhắc trong thông điệp commit (#123, Closes #45, đường dẫn plans/.../phase-XX.md); mảng rỗng nếu không có.\n` +
    `Bỏ qua working tree và thay đổi chưa commit. Trả ok, base (đúng "${base}"), mergeBase (SHA đầy đủ), head (SHA đầy đủ của HEAD), commits (mỗi phần tử "<sha ngắn> <tiêu đề>", cũ → mới), files (đường dẫn tệp đổi), lines, sensitive, sensitiveReason, specRefs và reason (rỗng khi ok=true).`,
    { agentType: "explorer", label: "Kiểm tra phạm vi", phase: "Kiểm tra phạm vi", schema: scopeSchema },
  );
  if (!check) return { status: "no_review", base, reason: "Không kiểm tra được phạm vi commit (bước kiểm tra lỗi hoặc không trả đúng schema)." };
  if (!check.ok || !check.commits.length || !check.files.length) {
    return { status: "no_review", base, reason: check.reason || "Diff rỗng: không có commit hoặc tệp nào để review." };
  }
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(check.head) || !sha.test(check.mergeBase)) {
    return { status: "no_review", base, reason: "Bước kiểm tra không trả SHA đầy đủ hợp lệ cho HEAD hoặc merge-base." };
  }
  diffStats = check;
  specRefs = check.specRefs;
  scope = `Review theo commit, không đọc working tree và thay đổi chưa commit. HEAD đã ghim: ${check.head}; merge-base với ${base}: ${check.mergeBase}.\n` +
    `Xem diff bằng: git diff --merge-base ${base} ${check.head}. Xem tệp tại commit bằng: git show ${check.head}:<đường dẫn>.\n` +
    `Commit (${base}..${check.head}):\n${check.commits.map((commit) => `- ${commit}`).join("\n")}\n` +
    `Tệp đổi:\n${check.files.map((file) => `- ${file}`).join("\n")}`;
}

// Scope gate adversarial: bỏ khi ≤2 tệp, ≤30 dòng và không đụng auth/deps/schema; chưa đánh giá được thì không chạy ngầm.
const sensitivePath = /(^|\/)(auth|middleware|security|crypto)(\/|[._-]|$)|(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|go\.(mod|sum)|Cargo\.(toml|lock)|poetry\.lock|Gemfile(\.lock)?)$|(^|\/)(schema|migrations?|prisma)(\/|[._-]|$)|\.sql$|(^|\/)\.env/i;
const gate = (stats) => {
  if (adversarialArg === true) return { run: true, reason: "args.adversarial=true" };
  const hits = stats ? stats.files.filter((file) => sensitivePath.test(file)) : [];
  if (stats && (stats.sensitive || hits.length)) {
    return { run: true, reason: `Đụng auth/deps/schema nên không bỏ qua dù args.adversarial=${adversarialArg}: ${stats.sensitiveReason || hits.join(", ")}` };
  }
  if (adversarialArg === false) return { run: false, reason: "args.adversarial=false" };
  if (!stats) return { run: false, reason: "Không có thống kê diff (args.scope tự cấp): truyền args.adversarial=true để chạy." };
  if (stats.files.length > 2 || stats.lines > 30) return { run: true, reason: `Trên ngưỡng (${stats.files.length} tệp, ${stats.lines} dòng).` };
  return { run: false, reason: `Adversarial: skipped (below threshold: ${stats.files.length} tệp, ${stats.lines} dòng, không đụng auth/deps/schema).` };
};
const adversarialGate = gate(diffStats);
const specSource = specArg?.trim()
  ? `Spec do bên gọi cấp (văn bản hoặc đường dẫn/issue; đọc nếu là đường dẫn hoặc issue):\n${specArg}`
  : specRefs.length ? `Spec nằm ở các tham chiếu trong commit: ${specRefs.join(", ")}. Đọc bằng gh issue view hoặc đọc tệp plan.` : null;
if (!specSource) log("Trục Spec: no spec (không có args.spec và commit không nhắc issue/plan); bỏ trục này.");
if (!adversarialGate.run) log(adversarialGate.reason);

const reviewerOptions = { provider: reviewer?.provider, model: reviewer?.model, effort: reviewer?.effort, agentType: "code-reviewer", phase: "Review diff" };
const refsHint = `Cần chi tiết thì gọi read_agent_reference với agent "code-reviewer".`;
const jobs = {
  quality: () => agent(
    `Trục CHẤT LƯỢNG (tách khỏi Spec và adversarial, không bàn về yêu cầu). Rà soát phạm vi sau và trả findings có ID duy nhất. Đối chiếu chuẩn của repo trước (CODING_STANDARDS, CONTRIBUTING, AGENTS.md và bảng chỉ mục docs của nó, CLAUDE.md là fallback, lint), sau đó smell baseline của Fowler: chuẩn repo thắng, smell chỉ là judgement call và không quá Low trừ khi che lỗi hành vi có bằng chứng. ${refsHint} (smell-baseline.md). Workflow sẽ giao batch cho verifier sau bước này.\n${scope}`,
    { ...reviewerOptions, label: "Review diff", schema: findingsSchema, includeProvider: true },
  ),
};
if (specSource) {
  jobs.spec = () => agent(
    `Trục SPEC (tách khỏi chất lượng; không bàn về style). Tìm spec rồi đối chiếu từng yêu cầu với diff: thiếu (MISSING), làm thừa ngoài contract/outcome của spec (EXTRA; chọn path hoặc hàm khác gợi ý mà vẫn giữ contract thì không phải EXTRA hay WRONG), làm sai (WRONG). Mỗi finding trích nguyên dòng spec (specQuote) và vị trí trong diff. Không tìm được hoặc không đọc được spec thì specFound=false và findings rỗng; không tự đoán yêu cầu. ${refsHint} (spec-compliance.md).\n${specSource}\n${scope}`,
    { ...reviewerOptions, label: "Review spec", schema: specFindingsSchema, includeProvider: true },
  );
}
if (adversarialGate.run) {
  jobs.adversarial = () => agent(
    `Trục ADVERSARIAL: phá code. Giả định yêu cầu đã đáp ứng; tìm mọi cách thay đổi này vẫn hỏng, bị khai thác hoặc cho kết quả sai (bảo mật, giả định sai, lỗi và cạn tài nguyên, race, hỏng dữ liệu, chuỗi cung ứng, quan sát). Chỉ dòng thêm/sửa. Không khen, chỉ báo vấn đề; không có thì findings rỗng. Mỗi finding có cách kích hoạt và tác động. ${refsHint} (adversarial-scope-gate.md).\n${scope}`,
    { ...reviewerOptions, label: "Review adversarial", schema: adversarialSchema, includeProvider: true },
  );
}
const names = Object.keys(jobs);
const outputs = await parallel(names.map((name) => jobs[name]));
const got = Object.fromEntries(names.map((name, index) => [name, outputs[index]]));

// Giữ kết quả của các trục còn lại khi một trục lỗi; chỉ trả status "failed" khi không trục nào có kết quả.
const specOut = got.spec?.value;
const adversarialOut = got.adversarial?.value;
if (!got.quality && !specOut && !adversarialOut) return { status: "failed", reason: "Cả ba trục review (chất lượng, Spec, adversarial) lỗi hoặc không trả đúng schema: chưa review xong, không coi là sạch." };
const qualityFailed = !got.quality;
if (qualityFailed) log("Trục chất lượng lỗi hoặc không trả đúng schema; giữ kết quả các trục còn lại.");
const review = got.quality?.value ?? { findings: [] };
const reviewerProviders = [got.quality, got.spec, got.adversarial].filter(Boolean).map(({ provider }) => provider);
const actualReviewerProvider = reviewerProviders[0];
const actualReviewerModel = [got.quality, got.spec, got.adversarial].filter(Boolean).map(({ model }) => model)[0];

// Ba trục dùng chung một batch verify; ID của spec và adversarial được thêm tiền tố để không đụng ID của trục chất lượng.
const taken = new Set(review.findings.map(({ id }) => id));
const uniqueId = (prefix, id) => {
  let value = `${prefix}${id}`;
  while (taken.has(value)) value += "'";
  taken.add(value);
  return value;
};
const specFindings = (specOut?.findings ?? []).map((finding) => ({ ...finding, id: uniqueId("S-", finding.id) }));
const adversarialFindings = (adversarialOut?.findings ?? []).map((finding) => ({ ...finding, id: uniqueId("A-", finding.id) }));
const toVerifierShape = {
  spec: ({ id, kind, severity, location, specQuote, issue, evidence }) =>
    ({ id, severity, location, issue: `[${kind}] ${issue}`, evidence: `Spec: "${specQuote}". ${evidence}` }),
  adversarial: ({ id, severity, category, location, attack, impact, fix }) =>
    ({ id, severity, location, issue: `[${category}] ${attack}`, evidence: `Tác động: ${impact}. Hướng sửa: ${fix}` }),
};
const axes = {
  quality: { items: review.findings, forVerifier: (finding) => finding },
  spec: { items: specFindings, forVerifier: toVerifierShape.spec },
  adversarial: { items: adversarialFindings, forVerifier: toVerifierShape.adversarial },
};
const batch = Object.values(axes).flatMap(({ items, forVerifier }) =>
  items.filter(({ severity }) => severity !== "Low").map(forVerifier));

let verification = null;
let sameProvider = false;
if (batch.length) {
  phase("Kiểm chứng finding");
  const verificationResult = await agent(
    `Thử bác bỏ từng finding trong batch dựa trên code và test. Giữ nguyên ID trong verdict. Finding có thể đến từ trục chất lượng, Spec (ID bắt đầu S-) hoặc adversarial (ID bắt đầu A-); kiểm từng cái theo bằng chứng của nó, không xếp hạng giữa các trục.\n${specSource ? `Spec cho finding S-*:\n${specSource}\n` : ""}Phạm vi: ${scope}\n${JSON.stringify(batch)}`,
    { provider: verifier?.provider, model: verifier?.model, effort: verifier?.effort,
      agentType: "verifier", label: "Kiểm chứng batch", phase: "Kiểm chứng finding", schema: verdictsSchema,
      excludedProvider: actualReviewerProvider, excludedModel: actualReviewerModel, includeProvider: true },
  );
  verification = verificationResult?.value ?? null;
  // Verifier chạy cùng provider với reviewer khi provider còn lại không khả dụng hoặc bị tắt (D9), hoặc khi chỉ còn một provider bật.
  sameProvider = Boolean(verificationResult) && reviewerProviders.includes(verificationResult.provider);
  if (sameProvider) log(`Kiểm chứng cùng provider (${actualReviewerProvider}): provider khác không khả dụng, nên độ độc lập thấp hơn.`);
  if (!verification) log("Verifier chưa trả được verdict theo schema.");
}
const verdictOf = (id) => {
  const matches = verification?.verdicts.filter((verdict) => verdict.id === id);
  return matches?.length === 1 ? matches[0] : null;
};

// Adjudicate (tất định, ghi lý do): refuted → Reject; confirmed → Accept; Critical/High chưa kiểm chứng được → Accept
// (nghiêng về phía người tấn công); Medium chưa kiểm chứng và mọi Low (không qua verifier) → Defer, không chặn merge.
const adjudication = [];
const deferred = [];
const settle = (axis) => {
  const { items, forVerifier } = axes[axis];
  const kept = [];
  let refuted = 0;
  for (const finding of items) {
    if (finding.severity === "Low") {
      adjudication.push({ id: finding.id, axis, decision: "Defer", reason: "Low: không qua verifier, không chặn merge." });
      deferred.push({ axis, ...forVerifier(finding) });
      continue;
    }
    const verdict = verdictOf(finding.id);
    const state = verdict?.verdict ?? "uncertain";
    if (state === "refuted") {
      refuted++;
      adjudication.push({ id: finding.id, axis, decision: "Reject", reason: verdict.evidence });
      continue;
    }
    const accept = state === "confirmed" || finding.severity === "Critical" || finding.severity === "High";
    adjudication.push({
      id: finding.id, axis, decision: accept ? "Accept" : "Defer",
      reason: state === "confirmed" ? "Verifier xác nhận." : accept ? `${finding.severity} chưa kiểm chứng được: nghiêng về phía sửa.` : "Medium chưa kiểm chứng được: theo dõi, không chặn merge.",
    });
    kept.push({ ...finding, verdict: state, verification: verdict?.evidence ?? null });
  }
  return { findings: kept, refuted };
};
const quality = settle("quality");
const spec = specSource
  ? (specOut?.specFound === false || !specOut
    ? { status: specOut ? "no spec" : "failed", reason: specOut ? `Không đọc được spec (${specOut.specSource || specSource}).` : "Bước review Spec lỗi hoặc không trả đúng schema.", findings: [], refuted: 0 }
    : { status: "reviewed", source: specOut.specSource, ...settle("spec") })
  : { status: "no spec", reason: "Không có args.spec và commit không nhắc issue/plan.", findings: [], refuted: 0 };
const adversarial = adversarialGate.run
  ? (adversarialOut ? { status: "reviewed", reason: adversarialGate.reason, ...settle("adversarial") }
    : { status: "failed", reason: "Bước adversarial lỗi hoặc không trả đúng schema.", findings: [], refuted: 0 })
  : { status: "skipped", reason: adversarialGate.reason, findings: [], refuted: 0 };

// findings và refuted giữ nguyên nghĩa cũ (trục chất lượng); Spec và adversarial báo riêng, không trộn.
return {
  findings: quality.findings,
  refuted: quality.refuted,
  spec,
  adversarial,
  adjudication,
  deferred,
  ...(qualityFailed ? { quality: { status: "failed", reason: "Bước review chất lượng lỗi hoặc không trả đúng schema." } } : {}),
  ...(sameProvider ? { verification: `Kiểm chứng cùng provider (${actualReviewerProvider}): provider khác không khả dụng.` } : {}),
};
