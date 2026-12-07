# Checklist bảo mật (STRIDE, OWASP, secret)

Dùng cho `security-audit`. Chỉ đọc; không sửa tệp, không chạy lệnh sửa (`npm audit fix`, `pip-audit --fix`).

## STRIDE

| Nhóm | Kiểm |
|---|---|
| **S**poofing | Endpoint yêu cầu xác thực (trừ chủ ý công khai); mật khẩu băm bcrypt/argon2, không MD5/SHA1; JWT có `exp` và kiểm phía server; cookie phiên `Secure`/`HttpOnly`/`SameSite`; OAuth có `state`; không còn credential mặc định |
| **T**ampering | Validate input (kiểu, độ dài, định dạng); truy vấn tham số hoá, không nối chuỗi; CSRF token cho thao tác đổi trạng thái; upload kiểm magic bytes, kích thước; không deserialize dữ liệu không tin cậy; GET không đổi dữ liệu |
| **R**epudiation | Log sự kiện đăng nhập/đăng xuất/thất bại, từ chối phân quyền, sửa dữ liệu (ai, khi nào); log không chứa mật khẩu, token, PII |
| **I**nfo disclosure | Lỗi production không lộ stack trace; response không lộ ID nội bộ, đường dẫn; mã hoá at-rest và TLS ≥1.2; `.env` và tệp credential nằm trong `.gitignore`; không trả thừa trường |
| **D**oS | Rate limit ở đăng nhập và endpoint nhạy cảm; giới hạn kích thước body; phân trang mọi danh sách; timeout cho gọi ngoài/DB; regex không backtrack thảm hoạ (ReDoS); job nền có giới hạn đồng thời |
| **E**levation | RBAC kiểm phía server; IDOR (user A đọc tài nguyên user B); endpoint admin có middleware riêng; service account tối thiểu quyền |

## OWASP Top 10

| # | Hạng mục | Kiểm |
|---|---|---|
| A01 | Broken Access Control | Thiếu kiểm quyền, IDOR, CORS rộng, path traversal |
| A02 | Cryptographic Failures | Hash yếu, lưu plaintext, thiếu TLS, cipher yếu |
| A03 | Injection | SQL/NoSQL/OS command/LDAP/template từ input chưa làm sạch |
| A04 | Insecure Design | Lỗi logic nghiệp vụ, thiếu abuse case |
| A05 | Security Misconfiguration | Credential mặc định, trang lỗi dài dòng, cổng/tính năng thừa |
| A06 | Vulnerable Components | Dependency lỗi thời, CVE đã biết |
| A07 | Auth Failures | Brute force, credential stuffing, session fixation, token yếu |
| A08 | Data Integrity | Cập nhật không ký, deserialize không kiểm, CI/CD bị chiếm |
| A09 | Logging Failures | Thiếu log sự kiện bảo mật, không cảnh báo |
| A10 | SSRF | URL do người dùng cấp được fetch không kiểm, vào được dịch vụ nội bộ |

Mẫu grep nhanh cho A03/A01: nối chuỗi trong `query|sql|execute(`, template literal `${` trong truy vấn, `innerHTML =`, `dangerouslySetInnerHTML`, `exec(`/`spawn(` với input, `readFile(` với `req.*`, `eval(`, `new Function(`, `Math.random()` cho token, `yaml.load(`/`pickle.loads(`.

## Dependency audit

| Stack | Lệnh (chỉ đọc) |
|---|---|
| Node | `npm audit --json` |
| Python | `pip-audit --format json` |
| Go | `govulncheck ./...` |
| Ruby | `bundle audit check` (không `--update` nếu không có mạng) |
| Rust | `cargo audit` |
| Java/Maven | `mvn dependency-check:check` |

Công cụ không có hoặc không có mạng thì ghi `ran=false` kèm lý do, không bịa kết quả. Lỗi dependency có nâng cấp phá vỡ (major) vẫn báo, ghi rõ trong gợi ý sửa.

## Mẫu regex secret

Độ tin cậy cao:

```
AKIA[0-9A-Z]{16}
gh[pousr]_[A-Za-z0-9_]{36,255}
github_pat_[A-Za-z0-9_]{22,}
sk_live_[0-9a-zA-Z]{24,}
xox[baprs]-[0-9a-zA-Z-]{10,}
AIza[0-9A-Za-z_-]{35}
sk-ant-[A-Za-z0-9_-]{40,}
-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----
eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}
```

Cần xác minh ngữ cảnh:

```
(?i)(api[_-]?key|apikey|api[_-]?secret)\s*[:=]\s*['"][A-Za-z0-9/+=]{16,}['"]
(?i)(postgres|mysql|mongodb|redis)://[^:]+:[^@]+@
(?i)(password|passwd|pwd)\s*[:=]\s*['"][^'"]{8,}['"]
(?i)(secret|token|credential)\s*[:=]\s*['"][A-Za-z0-9/+=]{16,}['"]
```

Loại trừ: tệp `*.example`, `*.test.*`, `*.spec.*`, `*.md` khi giá trị rõ là placeholder (`YOUR_`, `REPLACE_`, `xxx`, `<your-token>`); thư mục `node_modules/`, `dist/`, `vendor/`; dòng chỉ đọc biến môi trường (`process.env.`, `os.getenv(`).

## Quy tắc che secret

- Chỉ hiện **4 ký tự đầu và 2 ký tự cuối**: `AKIA…LE`. Giá trị ngắn hơn 12 ký tự thì che hoàn toàn: `<REDACTED>`.
- **Không bao giờ** ghi giá trị đầy đủ vào finding, evidence, log hay lệnh. Với finding secret chỉ trả `first4`, `last2`, `length`.
- Khóa private (PEM): không trích thân khóa.
- Script `security-audit` còn quét lại mọi trường văn bản và che lần nữa; đừng dựa vào bước đó thay cho việc tự che.

## Mức độ

Critical: khai thác được ngay, lộ dữ liệu hoặc RCE, secret còn hiệu lực. High: khai thác với nỗ lực vừa, tác động lớn. Medium: khai thác hạn chế. Low: lý thuyết hoặc defense-in-depth. Mỗi finding cần vị trí `tệp:dòng`, điều kiện kích hoạt và bằng chứng.
