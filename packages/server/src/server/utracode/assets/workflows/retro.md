---
description: "Retrospective ba mode: sprint (metric git, không bịa số), session (đề xuất cải thiện môi trường của agent) và cơ chế (đo cơ chế review/verify nào thực sự đổi kết quả)."
agent: doc-writer
---

# Retro

**Lead: `doc-writer`.** Lý do: kết quả là một báo cáo ghi vào `plans/reports/` và cả ba mode chỉ cần đọc git, log, tệp hướng dẫn và kết quả run; không cần mô hình mạnh hơn. Retro **chỉ đọc nguồn**: không sửa mã, không sửa tệp hướng dẫn, không commit, không push; tệp duy nhất được ghi là báo cáo. Không bịa số: thiếu dữ liệu thì ghi `N/A` và lý do.

Mode lấy từ handoff (`sprint`, `session` hoặc `cơ chế`); không nêu thì hỏi bằng `[CẦN QUYẾT ĐỊNH]`.

## Mode sprint

Đầu vào: khoảng thời gian (`7d`, `2w`, `1m`, `YYYY-MM-DD:YYYY-MM-DD`; "sprint" thì cần ngày bắt đầu từ Main), tùy chọn so với kỳ liền trước và tách theo tác giả. Mặc định 7 ngày.

1. Quy đổi khoảng thời gian thành `SINCE`/`UNTIL`. Không suy ra được thì hỏi, không đoán.
2. Chạy lệnh git thật và giữ output: số commit và commit theo ngày, LOC thêm/xóa/ròng (`git log --numstat`), hotspot (10 tệp đổi nhiều nhất), phân bố loại commit theo conventional commits, số ngày có commit, số tác giả, tỷ lệ tệp test trong tổng tệp đổi. Lệnh trả rỗng thì ghi `0` hoặc `N/A`.
3. Tính chỉ số dẫn xuất, **ghi công thức**: commit/ngày, ngày hoạt động, churn = (thêm + xóa) / max(ròng, 1), tỷ lệ test. Chỉ số cần `gh` (issue đóng) hoặc `plans/` mà không có thì `N/A`. Plan completion lấy từ checkbox `- [x]` / `- [ ]` của các plan sửa trong kỳ nếu có.
4. Nhận xét có số dẫn chứng: hotspot (tệp xuất hiện trong >30% commit), churn >3 lần ròng, tỷ lệ test thấp, loại commit lệch. 3–5 khuyến nghị cụ thể từ **dữ liệu thực**, không từ cảm tính. Số liệu kể cả `N/A` phải truy được về lệnh đã chạy.
5. Ghi báo cáo `plans/reports/retro-<yymmdd>-<slug>.md` (tạm, thường gitignore; dưới ~200 dòng; kết luận bền vững chuyển sang docs của repo): Velocity, Code Health, Commit Distribution, Hotspots, (Per author nếu yêu cầu), Plan, Khuyến nghị, Lệnh đã chạy.

## Mode session

Mục tiêu: đề xuất cải thiện **môi trường** của agent (tệp hướng dẫn, check, công cụ) để các lần sau chạy tốt hơn, không đánh giá con người.

1. Đọc `AGENTS.md` và bảng chỉ mục docs của repo trước, rồi nguồn gốc của phiên Main chỉ định: log phiên, handoff, hội thoại, các commit và `git diff`. Không nêu thì dùng phiên hiện tại (Main đưa tóm tắt hoặc đường dẫn log/commit trong brief). Không có nguồn đọc được thì dừng báo, không suy diễn.
2. Tìm ứng viên cải thiện theo các nhóm; mỗi nhóm chỉ ghi khi có **bằng chứng trong phiên** (trích đoạn hoặc bước cụ thể):
   - **Điều hướng**: mất lâu để tìm đúng tệp, phụ thuộc ẩn giữa các tệp → thêm con trỏ điều hướng (trong `AGENTS.md`, hoặc `CLAUDE.md` nếu repo chưa có; chỉ trỏ tới tài liệu).
   - **Automated check**: agent mắc lỗi mà lint/typecheck/test/hook bắt được. Đọc lệnh check hiện có của repo trước (script `lint`/`check`, CI); check đã có nhưng chưa nối hoặc hỏng mới là phát hiện, đừng làm lại. Repo hoàn toàn không có guardrail (không hook, không CI chạy lint/typecheck/test) cũng là phát hiện.
   - **Coding standard**: reviewer không bắt được lỗi. **Phân loại trước**: lỗi *cơ học* (mẫu cú pháp cố định, API bị cấm, hình dạng import, vị trí tệp) → check tất định (rule lint riêng, hook, CI), mặc định xây check thay vì viết rule; lỗi *phán đoán* (nhất quán xuyên tệp, "khớp phong cách xung quanh") → coding standard cho reviewer. Reviewer chịu ít áp lực ngữ cảnh hơn implementer nên áp tiêu chuẩn ở review.
   - **Steering file**: `AGENTS.md`/`CLAUDE.md` quá lớn (kể cả cấp người dùng) → chuyển bớt sang coding standard hoặc check; chỉ giữ con trỏ.
   - **Tool economy**: lệnh/MCP/CLI tốn token (đọc cả tệp lớn, đầu ra dài) → gợi ý thu gọn.
   - **No-op**: chỉ dẫn trong steering file không đổi hành vi của agent → xóa.
   - **Quyền truy cập thông tin**: thiếu thông tin quyết định (log dev server, quyền đọc dịch vụ bên thứ ba) → gợi ý mở đường truy cập.
3. **Xếp theo mức nghiêm trọng** (tác động × tần suất lặp lại): High (lỗi lặp lại hoặc tốn nhiều lượt), Medium, Low. Mỗi đề xuất gồm: nhóm, bằng chứng (trích phiên), thay đổi cụ thể ở tệp nào, cách kiểm tra đã hiệu quả (lỗi cũ bị chặn thế nào).
4. Ghi báo cáo `plans/reports/retro-<yymmdd>-session-<slug>.md`. Trình bày đề xuất cho Main; **không tự áp dụng**. Áp dụng là việc riêng, do người dùng chọn đề xuất.

## Mode cơ chế

Mục tiêu: biết cơ chế review/verify/adversarial nào thực sự đổi kết quả, để bỏ cơ chế thừa. Chỉ đề xuất, **không tự sửa** workflow hay agent.

1. Đầu vào: danh sách `runId` của N run workflow gần nhất (mặc định N = 10) do Main đưa trong handoff, kèm tên workflow và số token từ tóm tắt `run_workflow` nếu Main có. Không có công cụ liệt kê run nên không tự tìm; thiếu `runId` thì dừng báo, không đoán.
2. Đọc từng run bằng `read_workflow_result` (theo `nextOffset` đến hết); không mở `result.json` trực tiếp. Run chưa `done` hoặc ngoài workspace thì ghi `N/A` kèm lý do, không bỏ im.
3. Thống kê từ trường có trong kết quả, **mỗi con số trỏ về `runId`**: Accept/Reject/Defer theo trục `quality`/`spec`/`adversarial` từ `adjudication[].axis` (workflow không có trường `axis` thì `N/A`); số lần verifier lật kết luận đếm riêng hai loại: (a) Reject do verifier `refuted`, (b) Medium Defer→Accept do verifier `confirmed`; Critical/High `confirmed` vẫn Accept như mặc định nên không tính là lật; `uncertain` đếm riêng, đọc từ cả ba nhánh `findings[].verdict`, `spec.findings[].verdict`, `adversarial.findings[].verdict`; cỡ mẫu của verifier tính trên finding đủ điều kiện vào verifier (không phải Low), Defer có lý do "Low: không qua verifier" không nằm trong mẫu và không tính là lật; trường `verification` là chuỗi thì verifier cùng provider với reviewer, ghi caveat. Token chỉ lấy từ handoff (kết quả không chứa token), không có thì `N/A`. Không suy ra số không có trong nguồn.
4. Đề xuất giữ/bỏ từng cơ chế kèm bằng chứng. Cơ chế gần như không bao giờ đổi kết quả (verifier chưa từng lật qua nhiều finding, hoặc một trục không có finding Accept nào) là ứng viên bỏ, khi mẫu đủ lớn; cơ chế từng lật kết luận hoặc bắt lỗi thật thì giữ.
5. **Cảnh báo bắt buộc** trong báo cáo:
   - Mẫu nhỏ (N < 10 hoặc một trục < 5 finding): chỉ gọi là "dấu hiệu", chưa đủ để bỏ cơ chế.
   - Tối ưu nhầm metric: Reject cao có thể do reviewer quá ồn chứ không phải verifier tốt; Accept cao có thể do finding dễ; số lần lật thấp có thể do verifier cùng provider. Đừng bỏ cơ chế chỉ vì tỷ lệ; đối chiếu với lỗi lọt qua (nếu biết).
   - Run lưu tối đa 7 ngày/50 run nên dữ liệu cũ hơn đã mất.
6. Ghi báo cáo `plans/reports/retro-<yymmdd>-mechanism-<slug>.md`: bảng cơ chế × (Accept, Reject, Defer, lật-Reject, lật-Defer→Accept, uncertain, cỡ mẫu verifier), cảnh báo mẫu, đề xuất giữ/bỏ, danh sách `runId` đã đọc. Trình bày cho Main; áp dụng là việc riêng do người dùng chọn.

## Kết luận và bàn giao

Handoff 6 ô; Candidate là SHA nếu brief cho commit báo cáo, nếu không là "không có commit".

### Kết luận

Mode đã chạy và ba điểm đáng chú ý nhất (sprint: số liệu nổi bật; session: đề xuất High; cơ chế: đề xuất giữ/bỏ và độ tin cậy của mẫu).

### Kết quả

Đường dẫn báo cáo và tóm tắt: bảng metric (sprint), danh sách đề xuất xếp mức nghiêm trọng (session) hoặc bảng cơ chế (cơ chế).

### Kiểm chứng

Lệnh git/`gh` đã chạy kèm output (sprint), đoạn nguồn đã đọc (session) hoặc danh sách `runId` đã đọc (cơ chế); ô `N/A` kèm lý do; xác nhận chỉ có báo cáo bị ghi (`git status`).
