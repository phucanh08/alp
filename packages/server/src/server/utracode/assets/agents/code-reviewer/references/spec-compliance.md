# Trục Spec: thay đổi có làm đúng điều được yêu cầu không

Trục này tách khỏi chất lượng. Code theo mọi chuẩn mà làm sai việc thì Spec fail; code làm đúng việc mà phá quy ước thì Spec pass, chất lượng fail. Báo riêng để trục này không che trục kia.

## Lấy spec

1. `args.spec` hoặc spec trong handoff (văn bản hoặc đường dẫn).
2. Issue/plan được nhắc trong commit (`#123`, `Closes #45`, đường dẫn `plans/.../phase-XX.md`): đọc bằng `gh issue view` hoặc đọc tệp.
3. Không có spec nào: **bỏ trục này và ghi "no spec"**. Không tự đoán yêu cầu từ code.

## Quy trình

1. Liệt kê từng yêu cầu và tiêu chí nghiệm thu trong spec.
2. Đối chiếu từng yêu cầu với diff (đọc tại SHA đã ghim, không đọc working tree):
   - Có và đúng → PASS (không cần finding).
   - Thiếu hoặc làm dở → **MISSING**.
   - Có nhưng làm sai so với spec → **WRONG**.
   - Có trong diff mà contract/outcome của spec không đòi (scope creep) → **EXTRA**, trừ khi spec cho phép hoặc nó là điều kiện cần của yêu cầu khác. EXTRA là ngoài contract/outcome; chọn path hoặc hàm khác với gợi ý của plan không phải EXTRA hay WRONG. Hỏi "giữ contract/outcome không?" trước khi kết luận.
3. Mỗi finding **trích nguyên dòng spec hoặc dòng contract** (`specQuote`) và `tệp:dòng` trong diff (hoặc ghi "không có trong diff" cho MISSING).

## Severity

- MISSING/WRONG của yêu cầu cốt lõi hoặc tiêu chí nghiệm thu: High trở lên.
- MISSING/WRONG của yêu cầu phụ: Medium.
- EXTRA: Medium nếu đổi hành vi hoặc public API ngoài phạm vi, Low nếu chỉ thêm code thừa.

## Dấu hiệu sai

- Bỏ trục này vì "code trông ổn".
- Chấp nhận EXTRA không có lý do trong spec.
- Review chất lượng trước khi biết spec có được đáp ứng không.
