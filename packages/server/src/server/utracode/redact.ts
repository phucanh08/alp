// Redacts secret-looking patterns before context leaves the calling agent (fork). Deterministic, always on.

const rules: Array<[type: string, pattern: RegExp]> = [
  // Khối PEM; nếu bị cắt dở (không có END) thì xoá tới hết chuỗi.
  [
    "private-key",
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  ],
  ["github-token", /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/g],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g],
  ["api-key", /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{15,}/g],
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi],
];

// Tên khoá chứa SECRET/TOKEN/PASSWORD/API_KEY/PRIVATE_KEY (vd NPM_TOKEN, AWS_SECRET_ACCESS_KEY, "db_password").
// Không khớp số nhiều "max_tokens" hay "token count" (không có dấu = hoặc :).
// Quét tuyến tính: regex chỉ tách "khoá + dấu = hoặc :" ở đầu token (lookbehind) và không chứa từ khoá,
// nên chuỗi dài lặp từ khoá không gây quay lui bậc hai. Việc kiểm từ khoá làm trên khoá đã tách.
const keyStart = /(?<![\w.-])(["']?)([\w.-]+)\1(\s*[=:]\s*)/g;
const secretKey = /(?:SECRET|TOKEN|PASSWORD|API_?KEY|PRIVATE_?KEY)(?!S\b)/i;
// Giá trị trong nháy kép có escape JSON (\"). Nháy đơn theo quy tắc shell: không có escape, nên
// 'abc\' kết thúc ở nháy đơn kế tiếp và không nuốt phép gán sau nó trên cùng dòng.
const valueAt = /"(?:[^"\\\n]|\\.)*"|"[^"\n]*"|'[^'\n]*'|[^\s"',;}]+/y;

function redactKeyValues(text: string): string {
  let out = "";
  let cursor = 0;
  for (const match of text.matchAll(keyStart)) {
    const start = match.index;
    // Khoá nằm trong giá trị vừa che thì bỏ qua; khoá không phải secret không "ăn" giá trị của nó
    // nên secret lồng bên trong (vd {"cmd": "export PASSWORD=x"}) vẫn được quét.
    if (start < cursor || !secretKey.test(match[2])) continue;
    const valueStart = start + match[0].length;
    valueAt.lastIndex = valueStart;
    const value = valueAt.exec(text);
    if (!value) continue;
    out += `${text.slice(cursor, valueStart)}[REDACTED:secret-field]`;
    cursor = valueStart + value[0].length;
  }
  return out + text.slice(cursor);
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const [type, pattern] of rules) out = out.replace(pattern, `[REDACTED:${type}]`);
  return redactKeyValues(out);
}
