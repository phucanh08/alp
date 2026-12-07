# Adversarial: scope gate, tấn công, adjudicate

Adversarial là lượt phá code: giả định yêu cầu đã đáp ứng và hỏi "code này còn hỏng thế nào". Không khen, chỉ báo vấn đề.

## Scope gate

**Bỏ qua** adversarial khi đồng thời:
- diff ≤ 2 tệp,
- ≤ 30 dòng đổi (thêm + xoá),
- không đụng auth, deps hay schema.

Bỏ qua thì ghi `Adversarial: skipped (below threshold)`.

**Không bao giờ bỏ qua** khi: tệp trong `auth/`, `middleware/`, `security/`, `crypto/`; `package.json` hoặc lockfile đổi; biến môi trường thêm/đổi; schema DB đổi; route API thêm/đổi.

## Tấn công vào đâu (chỉ dòng thêm/sửa; code cũ ngoài phạm vi trừ khi thay đổi làm nó lộ lỗ hổng)

- **Bảo mật**: injection, bỏ qua auth, lộ secret (log, lỗi), tin input, SSRF, path traversal.
- **Giả định sai**: "không bao giờ null", "danh sách luôn có phần tử", "A luôn gọi trước B", "config luôn có", "API ngoài luôn trả 200".
- **Lỗi và cạn tài nguyên**: timeout, mất kết nối giữa giao dịch, cấp phát không giới hạn, thiếu timeout gọi ngoài, rò handle ở đường lỗi, ReDoS.
- **Race**: state chung không khoá, TOCTOU, thứ tự async ngầm, huỷ cache khi ghi đồng thời.
- **Hỏng dữ liệu**: ghi dở không rollback, ép kiểu bất ngờ, so sánh float, múi giờ.
- **Chuỗi cung ứng**: dependency mới (postinstall, maintainer), lockfile mất integrity, transitive dễ tổn thương.
- **Quan sát**: nuốt lỗi (`catch {}`), log thiếu ngữ cảnh, PII trong log.

Mỗi finding: severity, loại, `tệp:dòng`, cách kích hoạt, tác động, hướng sửa (không viết code sửa). Hơn 10 finding trên dưới 100 dòng đổi thường là quá tay: chỉ đào sâu Critical/Medium.

## Adjudicate

Mỗi finding có một phán quyết, không bỏ lặng:

| Phán quyết | Nghĩa | Hành động |
|---|---|---|
| **Accept** | Lỗi thật, có đường kích hoạt hoặc lý lẽ rõ | Phải sửa trước merge |
| **Reject** | Dương tính giả, đã được xử lý nơi khác, hoặc đường không thể xảy ra | Ghi lý do, không làm gì |
| **Defer** | Thật nhưng rủi ro thấp | Ghi lại để theo dõi, không chặn merge |

Luật: Critical thì Accept trừ khi chứng minh được là dương tính giả. Nghi ngờ nghiêng về phía người tấn công (sửa rẻ hơn bỏ sót). Hơn 50% bị Reject nghĩa là adversarial quá tay, vẫn báo đủ.
Finding từ Medium trở lên vẫn qua `verifier` (khác provider) như mọi finding khác trước khi chốt.

Vòng review lại sau sửa: chỉ đưa diff của lần sửa, kiểm finding Accept đã hết và lần sửa không sinh lỗi mới.
