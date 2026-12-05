export const meta = {
  name: "Quét bảo mật",
  description: "Xác định stack và phạm vi, quét song song bốn nhóm chỉ đọc (STRIDE, OWASP Top 10, dependency, secret), gom và dedupe theo severity, che secret (4 ký tự đầu, 2 cuối), kiểm chứng finding Medium trở lên bằng provider khác bên quét. Chỉ quét, không sửa; gợi ý fix-bug cho từng finding.",
  phases: [
    { title: "Kiểm tra phạm vi", detail: "Stack, tệp trong phạm vi, lệnh audit có sẵn" },
    { title: "Quét", detail: "STRIDE, OWASP, dependency, secret song song, mỗi nhóm một agent chỉ đọc" },
    { title: "Kiểm chứng finding", detail: "Medium trở lên, verifier khác provider" },
  ],
};

// args: { scope?, base?, scanner?, verifier? }
// - scope: đường dẫn/glob hoặc mô tả vùng cần quét. Không có thì dùng args.base (diff theo commit), không có nữa thì toàn repo.
// - scanner/verifier: { provider, model, effort }; hai provider hiệu lực phải khác nhau.
// Sandbox không chạy shell: mọi lệnh chạy qua agent() có Bash. Script KHÔNG sửa tệp; sửa từng finding bằng workflow fix-bug.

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
const classes = ["injection", "authn", "authz", "crypto", "secret", "dependency", "config", "dos", "logging", "ssrf", "integrity", "design", "other"];

const scopeSchema = object({
  ok: bool,
  mode: { type: "string", enum: ["scope", "diff", "repo"] },
  head: string,
  base: string,
  stack: strings,
  manifests: strings,
  auditCommands: strings,
  files: number,
  fileList: strings,
  description: string,
  reason: string,
});
const findingItem = object({
  id: string,
  severity,
  class: { type: "string", enum: classes },
  category: string,
  location: string,
  issue: string,
  evidence: string,
  fix: string,
});
const groupSchema = object({
  coverage: string,
  commands: strings,
  findings: { type: "array", items: findingItem },
});
const depsSchema = object({
  coverage: string,
  auditRan: bool,
  command: string,
  outputExcerpt: string,
  unavailableReason: string,
  findings: { type: "array", items: findingItem },
});
// Finding secret không bao giờ mang giá trị đầy đủ: chỉ first4, last2, length. Script tự dựng dạng che.
const secretItem = object({
  id: string,
  severity,
  kind: string,
  location: string,
  first4: string,
  last2: string,
  length: number,
  stillValid: { type: "string", enum: ["yes", "no", "unknown"] },
  evidence: string,
  fix: string,
});
const secretSchema = object({
  coverage: string,
  commands: strings,
  findings: { type: "array", items: secretItem },
});
const verdictsSchema = object({
  verdicts: {
    type: "array",
    items: object({ id: string, verdict: { type: "string", enum: ["confirmed", "refuted", "uncertain"] }, evidence: string }),
  },
});

const scope = args?.scope;
if (scope !== undefined && typeof scope !== "string") throw new Error("args.scope phải là chuỗi (đường dẫn, glob hoặc mô tả vùng quét).");
const baseArg = args?.base;
if (baseArg !== undefined && (typeof baseArg !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._\/@^~-]*$/.test(baseArg) || baseArg.includes(".."))) {
  throw new Error("args.base phải là tên nhánh, tag hoặc SHA hợp lệ.");
}
const explicitProvider = (selection) => {
  const model = typeof selection?.model === "string" ? selection.model.trim() : "";
  return selection?.provider ?? model.match(/^(codex|claude)\/.+$/)?.[1];
};
const scanner = args?.scanner;
const verifier = args?.verifier;
const scannerProvider = explicitProvider(scanner);
// Hai provider chọn rõ trùng nhau chỉ bị chặn khi còn ≥2 provider bật; còn đúng một provider thì runtime cho cùng provider khác model và gắn sameProviderVerification.
if (enabledProviders.length > 1 && scannerProvider && scannerProvider === explicitProvider(verifier)) throw new Error("Chọn provider khác bên quét cho verifier.");
const select = (selection) => ({ provider: selection?.provider, model: selection?.model, effort: selection?.effort });

const maxVerified = 40;
const chunkSize = 8;
const sha = /^[0-9a-f]{40}$/;
const rank = { Critical: 0, High: 1, Medium: 2, Low: 3 };

// Che secret: 4 ký tự đầu + 2 ký tự cuối; giá trị ngắn hơn 12 ký tự che hoàn toàn.
const mask = (first4, last2, length) => {
  const head = String(first4 ?? "").slice(0, 4);
  const tail = String(last2 ?? "").slice(-2);
  return Number(length) >= 12 && head.length === 4 && tail.length === 2 ? `${head}…${tail}` : "<REDACTED>";
};
const maskToken = (token) => (token.length >= 12 ? `${token.slice(0, 4)}…${token.slice(-2)}` : "<REDACTED>");
// Quét lại mọi trường văn bản bằng mẫu secret có cấu trúc rõ (phòng agent lỡ ghi giá trị đầy đủ).
const secretPatterns = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----|$)/g,
  /AKIA[0-9A-Z]{16}/g,
  /gh[pousr]_[A-Za-z0-9_]{36,255}/g,
  /github_pat_[A-Za-z0-9_]{22,}/g,
  /s[kr]_(?:live|test)_[0-9a-zA-Z]{24,}/g,
  /xox[baprs]-[0-9a-zA-Z-]{10,}/g,
  /AIza[0-9A-Za-z_-]{35}/g,
  /sk-ant-[A-Za-z0-9_-]{40,}/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /((?:postgres|mysql|mongodb|redis):\/\/[^:\s]+:)[^@\s]+(@)/gi,
  /((?:password|passwd|pwd|secret|token|api[_-]?key|api[_-]?secret)["']?\s*[:=]\s*["'])([^"'\s]{8,})(["'])/gi,
  // Dạng .env không nháy: NAME_KEY=value.
  /(\b[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PWD)[A-Z0-9_]*\s*[:=]\s*)(?!<REDACTED)([^\s"'`]{8,})/gi,
];
const scrub = (text) => {
  let out = String(text ?? "");
  out = out.replace(secretPatterns[0], "<REDACTED PRIVATE KEY>");
  for (const pattern of secretPatterns.slice(1, 9)) out = out.replace(pattern, maskToken);
  out = out.replace(secretPatterns[9], "$1<REDACTED>$2");
  out = out.replace(secretPatterns[10], (_, prefix, value, suffix) => `${prefix}${maskToken(value)}${suffix}`);
  out = out.replace(secretPatterns[11], (_, prefix, value) => `${prefix}${maskToken(value)}`);
  return out;
};
// Che đệ quy mọi chuỗi trong giá trị trả về (phòng agent ghi secret vào trường nào đó).
const deepScrub = (value) => {
  if (typeof value === "string") return scrub(value);
  if (Array.isArray(value)) return value.map(deepScrub);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, deepScrub(item)]));
  return value;
};

// Bước 1: phạm vi và stack.
phase("Kiểm tra phạm vi");
const modeText = scope?.trim()
  ? `Phạm vi do bên gọi cấp (mode="scope"): ${scope}`
  : baseArg
    ? `Phạm vi là diff theo commit (mode="diff") so với base "${baseArg}": git rev-parse --verify "${baseArg}^{commit}", git diff --merge-base "${baseArg}" HEAD --name-only. Diff rỗng thì ok=false.`
    : `Không có args.scope và args.base: quét toàn repo (mode="repo"), bỏ node_modules, dist, vendor, build, tệp sinh ra.`;
const check = await agent(
  `Chỉ đọc, không sửa tệp. Xác định phạm vi quét bảo mật.\n${modeText}\n` +
  `1. head = git rev-parse HEAD (40 ký tự); base = SHA/tên base nếu mode="diff", rỗng nếu không.\n` +
  `2. Stack: ngôn ngữ, framework, trình quản lý gói (stack), tệp manifest/lockfile (manifests), và lệnh audit dependency chỉ-đọc dùng được cho stack đó (auditCommands, ví dụ "npm audit --json"; không bao giờ lệnh có "fix").\n` +
  `3. fileList: tối đa 200 đường dẫn tệp trong phạm vi (ưu tiên route, auth, config, truy cập dữ liệu); files = tổng số tệp trong phạm vi; description = một câu mô tả phạm vi.\n` +
  `ok=false khi phạm vi rỗng, base không resolve được hoặc không đọc được repo; nêu lý do trong reason. Che mọi secret thấy được thành <REDACTED>.`,
  { agentType: "explorer", label: "Kiểm tra phạm vi", phase: "Kiểm tra phạm vi", schema: scopeSchema },
);
if (!check) return { status: "no_audit", reason: "Không xác định được phạm vi quét (bước kiểm tra lỗi hoặc không trả đúng schema)." };
if (!check.ok || !check.files) return { status: "no_audit", reason: check.reason || "Phạm vi quét rỗng." };
if (!sha.test(check.head)) return { status: "no_audit", reason: "Bước kiểm tra không trả SHA đầy đủ hợp lệ cho HEAD." };

const scopeBlock =
  `Phạm vi quét (HEAD ghim ${check.head}${check.base ? `, base ${check.base}` : ""}): ${check.description}\n` +
  `Stack: ${check.stack.join(", ") || "(chưa rõ)"}. ${check.files} tệp. Tệp chính:\n${check.fileList.map((file) => `- ${file}`).join("\n")}\n` +
  (check.base ? `Chỉ xét dòng thêm/sửa của diff: git diff --merge-base ${check.base} ${check.head}.\n` : "");
const common =
  `${scopeBlock}\nChỉ đọc: không sửa tệp, không chạy lệnh sửa/cài đặt, không gửi dữ liệu ra ngoài. Mỗi finding cần vị trí tệp:dòng, điều kiện kích hoạt và bằng chứng; không có thì không báo. ` +
  `ID duy nhất trong nhóm của bạn. Che mọi secret (4 ký tự đầu, 2 cuối), không bao giờ ghi giá trị đầy đủ. Cần checklist và mẫu thì gọi read_agent_reference với agent "code-reviewer", path "security-checklist.md".`;

// Bước 2: bốn nhóm quét song song (tối đa 4 agent đồng thời).
phase("Quét");
const outputs = await parallel([
  () => agent(
    `Nhóm STRIDE: Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege. Duyệt từng loại theo checklist cho code trong phạm vi.\n${common}`,
    { ...select(scanner), agentType: "code-reviewer", label: "Quét STRIDE", phase: "Quét", schema: groupSchema, includeProvider: true },
  ),
  () => agent(
    `Nhóm OWASP Top 10 (A01–A10): ghi category là mã hạng mục (ví dụ "A03"). Dùng mẫu grep của checklist rồi đọc ngữ cảnh để loại false positive.\n${common}`,
    { ...select(scanner), agentType: "code-reviewer", label: "Quét OWASP", phase: "Quét", schema: groupSchema, includeProvider: true },
  ),
  () => agent(
    `Nhóm dependency: chạy lệnh audit chỉ-đọc cho stack (gợi ý: ${check.auditCommands.join("; ") || "không có"}), chỉ đọc manifest/lockfile. Mỗi gói có lỗ hổng là một finding (class="dependency", location là manifest, evidence là advisory/CVE và phiên bản). ` +
    `Lệnh không có hoặc không chạy được (thiếu công cụ, không mạng) thì auditRan=false và nêu unavailableReason; không bịa kết quả. outputExcerpt là output thật đã cắt gọn.\n${common}`,
    { ...select(scanner), agentType: "explorer", label: "Quét dependency", phase: "Quét", schema: depsSchema, includeProvider: true },
  ),
  () => agent(
    `Nhóm secret: grep các mẫu secret (độ tin cậy cao trước), loại placeholder/test/ví dụ, kiểm giá trị có còn hiệu lực theo ngữ cảnh (stillValid; không gọi dịch vụ ngoài để thử). ` +
    `Với mỗi finding chỉ trả first4 (4 ký tự đầu), last2 (2 ký tự cuối) và length của giá trị; TUYỆT ĐỐI không đưa giá trị đầy đủ vào bất kỳ trường nào.\n${common}`,
    { ...select(scanner), agentType: "explorer", label: "Quét secret", phase: "Quét", schema: secretSchema, includeProvider: true },
  ),
]);
const [stride, owasp, deps, secrets] = outputs;
const groupNames = ["stride", "owasp", "dependency", "secret"];
const failedGroups = groupNames.filter((_, index) => !outputs[index]);
if (failedGroups.length === groupNames.length) return { status: "failed", reason: `Mọi nhóm quét lỗi hoặc không trả đúng schema (${failedGroups.join(", ")}): chưa audit xong, không coi là sạch.` };
if (failedGroups.length) log(`Nhóm quét lỗi hoặc không trả đúng schema: ${failedGroups.join(", ")}; giữ kết quả các nhóm còn lại.`);
const scannerProviders = [...new Set(outputs.filter(Boolean).map(({ provider }) => provider))];
const scannerModels = outputs.filter(Boolean).map(({ model }) => model);

// Gom: chuẩn hoá về một dạng, che secret, dedupe theo (vị trí, class), giữ severity cao nhất.
const normalized = [];
const addGroup = (group, source, convert) => {
  for (const item of group?.value.findings ?? []) normalized.push({ ...convert(item), source });
};
const text = (item) => ({
  severity: item.severity, class: item.class, category: item.category, location: item.location,
  issue: item.issue, evidence: item.evidence, fix: item.fix,
});
addGroup(stride, "stride", text);
addGroup(owasp, "owasp", text);
addGroup(deps, "dependency", (item) => ({ ...text(item), class: "dependency" }));
addGroup(secrets, "secret", (item) => {
  const masked = mask(item.first4, item.last2, item.length);
  return {
    severity: item.severity, class: "secret", category: item.kind, location: item.location,
    issue: `${item.kind}: giá trị ${masked} (${item.length} ký tự, còn hiệu lực: ${item.stillValid})`,
    evidence: item.evidence, fix: item.fix,
  };
});
const locationKey = (location) => String(location).toLowerCase().replace(/\s+/g, "").replace(/:(\d+)(?:-\d+)?$/, ":$1");
const merged = new Map();
for (const item of normalized) {
  const clean = {
    ...item,
    category: scrub(item.category), location: scrub(item.location), issue: scrub(item.issue),
    evidence: scrub(item.evidence), fix: scrub(item.fix),
  };
  // Dependency cùng manifest không có số dòng: thêm nội dung issue vào khoá để không gộp các gói khác nhau.
  const key = `${locationKey(clean.location)}|${clean.class}${clean.class === "dependency" ? `|${clean.issue.toLowerCase().replace(/\s+/g, " ")}` : ""}`;
  const existing = merged.get(key);
  if (!existing) {
    merged.set(key, { ...clean, sources: [clean.source] });
  } else {
    if (!existing.sources.includes(clean.source)) existing.sources.push(clean.source);
    if (rank[clean.severity] < rank[existing.severity]) {
      Object.assign(existing, { severity: clean.severity, issue: clean.issue, evidence: clean.evidence, fix: clean.fix, category: clean.category });
    }
  }
}
const prefix = { stride: "ST", owasp: "OW", dependency: "DP", secret: "SC" };
const findings = [...merged.values()]
  .sort((a, b) => rank[a.severity] - rank[b.severity])
  .map((item, index) => ({ id: `${prefix[item.sources[0]]}-${index + 1}`, ...item }));

// Bước 3: kiểm chứng Medium trở lên bằng verifier khác provider bên quét (chia batch để không vượt giới hạn IPC).
const toVerify = findings.filter(({ severity: level }) => level !== "Low").slice(0, maxVerified);
const verdicts = new Map();
let verifierSameProvider = false;
let verifierFailed = false;
if (toVerify.length) {
  phase("Kiểm chứng finding");
  const chunks = [];
  for (let index = 0; index < toVerify.length; index += chunkSize) chunks.push(toVerify.slice(index, index + chunkSize));
  const results = await parallel(chunks.map((chunk, index) => () => agent(
    `Thử bác bỏ từng finding dựa trên code thật. Giữ nguyên ID trong verdict. Chỉ đọc, không sửa tệp. Giá trị secret đã được che; không tìm cách khôi phục hay in giá trị đầy đủ. ` +
    `confirmed khi tái hiện được điều kiện và tác động; refuted khi code không như mô tả (đã có kiểm soát, là placeholder, không tới được); uncertain khi chưa đủ bằng chứng.\n` +
    `HEAD ghim: ${check.head}.\n${JSON.stringify(chunk.map(({ id, severity: level, class: kind, location, issue, evidence }) => ({ id, severity: level, class: kind, location, issue, evidence })))}`,
    { ...select(verifier), agentType: "verifier", label: `Kiểm chứng batch ${index + 1}`, phase: "Kiểm chứng finding", schema: verdictsSchema,
      excludedProvider: scannerProviders[0], excludedModel: scannerModels[0], includeProvider: true },
  )));
  for (const result of results) {
    if (!result) { verifierFailed = true; continue; }
    if (scannerProviders.includes(result.provider)) verifierSameProvider = true;
    for (const verdict of result.value.verdicts) {
      verdicts.set(verdict.id, verdicts.has(verdict.id) ? null : verdict); // ID trùng/mơ hồ coi như chưa kiểm chứng
    }
  }
  if (verifierSameProvider) log(`Kiểm chứng cùng provider (${scannerProviders.join(", ")}): provider khác không khả dụng, nên độ độc lập thấp hơn.`);
  if (verifierFailed) log("Một batch verifier lỗi hoặc không trả đúng schema; finding trong batch đó chưa được kiểm chứng.");
}

// Adjudicate tất định: refuted → Reject; confirmed → Accept; Critical/High chưa kiểm chứng → Accept (nghiêng về phía sửa);
// Medium chưa kiểm chứng và mọi Low → Defer.
const verifiedIds = new Set(toVerify.map(({ id }) => id));
const adjudication = [];
const kept = [];
const rejected = [];
for (const finding of findings) {
  const verdict = verdicts.get(finding.id) ?? null;
  const state = verifiedIds.has(finding.id) ? verdict?.verdict ?? "uncertain" : "not_verified";
  if (state === "refuted") {
    rejected.push({ id: finding.id, reason: scrub(verdict.evidence) });
    adjudication.push({ id: finding.id, decision: "Reject", reason: scrub(verdict.evidence) });
    continue;
  }
  const accept = state === "confirmed" || (state !== "not_verified" && (finding.severity === "Critical" || finding.severity === "High"));
  adjudication.push({
    id: finding.id, decision: accept ? "Accept" : "Defer",
    reason: state === "confirmed" ? "Verifier xác nhận."
      : accept ? `${finding.severity} chưa kiểm chứng được: nghiêng về phía sửa.`
        : finding.severity === "Low" ? "Low: không qua verifier, không chặn."
          : state === "not_verified" ? "Vượt giới hạn kiểm chứng của một lần chạy: theo dõi." : "Medium chưa kiểm chứng được: theo dõi.",
  });
  kept.push({
    ...finding, decision: accept ? "Accept" : "Defer", verdict: state, verification: scrub(verdict?.evidence ?? ""),
    // Gợi ý sửa từng finding bằng workflow fix-bug; script này không sửa.
    suggestedFix: accept ? {
      workflow: "fix-bug",
      args: { symptom: `[${finding.severity}] ${finding.class} tại ${finding.location}: ${finding.issue}`, scope: finding.location.replace(/:\d+(?:-\d+)?$/, "") },
    } : null,
  });
}

const counts = Object.fromEntries(Object.keys(rank).map((level) => [level, kept.filter(({ severity: s }) => s === level).length]));
const unknownRisk = [];
if (failedGroups.length) unknownRisk.push(`Nhóm quét không có kết quả: ${failedGroups.join(", ")}.`);
if (deps && !deps.value.auditRan) unknownRisk.push(`Dependency audit không chạy: ${deps.value.unavailableReason || "không rõ lý do"}.`);
if (verifierSameProvider) unknownRisk.push(`Kiểm chứng cùng provider (${scannerProviders.join(", ")}).`);
if (verifierFailed) unknownRisk.push("Có batch verifier không trả kết quả: finding trong batch đó chưa kiểm chứng.");
if (findings.filter(({ severity: s }) => s !== "Low").length > maxVerified) unknownRisk.push(`Chỉ kiểm chứng ${maxVerified} finding Medium trở lên đầu tiên (theo severity).`);
unknownRisk.push("Quét tĩnh theo mẫu và đọc code: không có finding không đồng nghĩa không có lỗ hổng.");

// Handoff 6 ô. Không có commit: candidate là báo cáo gắn với HEAD đã quét.
return deepScrub({
  status: "done",
  outcome: failedGroups.length ? "partial" : "complete",
  candidate: { type: "report", head: check.head, base: check.base || "" },
  scope: {
    mode: check.mode, description: check.description, stack: check.stack, files: check.files,
    coverage: Object.fromEntries([["stride", stride], ["owasp", owasp], ["dependency", deps], ["secret", secrets]].map(([name, group]) => [name, group?.value.coverage ?? "(lỗi)"])),
  },
  verification: {
    summary: counts,
    findings: kept,
    rejected,
    adjudication,
    dependencyAudit: deps ? { ran: deps.value.auditRan, command: deps.value.command, output: scrub(deps.value.outputExcerpt) } : null,
    commands: Object.fromEntries([["stride", stride], ["owasp", owasp], ["secret", secrets]].map(([name, group]) => [name, group && "commands" in group.value ? group.value.commands : []])),
    independent: verifierFailed || !toVerify.length ? null : { verifiedCount: toVerify.length, sameProvider: verifierSameProvider },
  },
  unknownRisk,
  ownership: { state: "released", reason: "Chỉ quét, không sửa tệp, không commit. Sửa từng finding Accept bằng fix-bug (xem suggestedFix)." },
});
