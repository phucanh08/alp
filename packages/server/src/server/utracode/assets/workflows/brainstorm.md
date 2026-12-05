---
description: "Brainstorm giải pháp: Main hỏi mở đầu, Worker scout code và docs, đưa 2–3 phương án có trade-off, tranh luận rồi chốt; kết thúc bằng một báo cáo. Cấm triển khai."
agent: planner
team:
  - agent: explorer
    role: Scout code và docs, kiểm một giả định khả thi cụ thể, chỉ đọc
    when: cần bằng chứng về cái đã có hoặc một phương án có khả thi không
  - agent: doc-writer
    role: Ghi báo cáo cuối vào thư mục báo cáo của repo
    when: Main yêu cầu lưu báo cáo thành tệp (lead chỉ đọc, không ghi được)
---

# Brainstorm

**Lead: `planner`** (chỉ đọc, model mặc định của agent). Lý do chọn: việc là so trade-off và phản biện lựa chọn, cần mô hình mạnh và quen scope challenge (`scope-challenge.md`, `read_agent_reference`, `agent: planner`). Bằng chứng về code/docs do `explorer` (rẻ, chỉ đọc) lấy và theo `recon-protocol.md` của `explorer`.

## Cấm triển khai

Không viết code, không dựng khung dự án, không sửa tệp ngoài báo cáo, không commit, không giao writer (ngoài `doc-writer` ghi báo cáo). Dù việc trông đơn giản: "đã biết lời giải" thì ghi ra mất 30 giây; "thử nhanh" thì prototype sẽ thành mã thật. Brainstorm cho biết **nên làm gì và vì sao**, không làm.

## Phần Main làm trước khi giao Worker (D2)

Main tự chạy phần này như `clarify-task` (đọc qua `read_workflow`; Worker không có kênh hỏi người dùng):

1. Nhắc lại ý định trong một câu. Tự tra trước, không hỏi điều grep được (`AGENTS.md` và bảng chỉ mục docs của nó, `CLAUDE.md` là fallback, README, `git log`, docs).
2. Hỏi **cả vòng trong một tin**, **tối đa 5 câu**, đánh số, mỗi câu kèm đáp án đề xuất và lý do: mục tiêu thật, ràng buộc (và cái nào chỉ là cách làm hiện tại), tiêu chí thành công đo được, người dùng bị ảnh hưởng, thời hạn hoặc ngân sách.
3. Việc có ≥3 mối quan tâm độc lập (ví dụ "nền tảng gồm chat, thanh toán, analytics") thì chia thành các brainstorm riêng trước, không tinh chỉnh chi tiết khi chưa chia.
4. Đưa kết quả vào brief giao Worker (Objective, Premise tách ràng buộc có nguồn khỏi lựa chọn đang dùng, Excluded, Verification). Concurrency: `read-only`.

## Các bước của lead

1. **Scout**: giao `explorer` tìm tệp, pattern, tài liệu liên quan và cái đã có để dùng lại (local → upstream → docs đúng version). Nhãn evidence theo `explorer`. Việc nhỏ thì lead tự đọc.
2. **Phương án**: đưa **2–3 phương án** thật sự khác nhau. Mỗi phương án nêu: làm gì, dùng lại gì, chi phí, rủi ro, khả năng đảo ngược, độ phức tạp vận hành. Theo YAGNI, KISS, DRY; đường nhẹ nhất còn tin được đứng đầu danh sách so sánh. Không dựng phương án bù nhìn.
3. **Tranh luận**: với từng phương án, nêu lập luận mạnh nhất chống lại nó và chất vấn Premise (ràng buộc nào thật, ràng buộc nào chỉ là thói quen). Trung thực thẳng thắn: phương án phi thực tế, over-engineered hoặc dễ gây hại thì nói thẳng. Giả định khả thi chưa chắc thì giao `explorer` kiểm một câu hỏi cụ thể, không suy đoán.
4. **Chốt**: nêu đề xuất, vì sao thắng phương án kế tiếp và bằng chứng nào sẽ đảo nó. Người dùng chưa chọn thì kết thúc lượt bằng `[CẦN QUYẾT ĐỊNH]` (các phương án, đề xuất, câu hỏi); Main hỏi người dùng rồi chuyển lời bằng `send_agent_prompt`. Người dùng phản bác thì tranh luận tiếp, chỉ với phần bị phản bác.
5. **Báo cáo** (sau khi đã chốt), ngắn: vấn đề và yêu cầu; các phương án với ưu/nhược; phương án chọn kèm lý do; rủi ro và giả định; tiêu chí thành công đo được; bước tiếp theo và phụ thuộc; câu hỏi còn mở. Lead trả nội dung trong handoff. Main muốn lưu tệp thì `doc-writer` ghi nguyên văn vào `plans/reports/` (theo quy ước đặt tên của repo), không tự thêm ý.
6. **Hỏi chuyển tiếp**: dòng cuối của báo cáo hỏi Main có chuyển sang `plan-changes` không (mang theo báo cáo làm đầu vào). Lead không tự lập plan chi tiết ở đây.

## Kết luận và bàn giao

Handoff 6 ô; lead chỉ đọc nên bỏ Candidate. Hoàn thành khi người dùng đã chọn; chưa chọn thì `partial` kèm `[CẦN QUYẾT ĐỊNH]`.

### Kết luận

Phương án được chọn (hoặc đề xuất đang chờ) và lý do một dòng.

### Kết quả

Báo cáo như bước 5, kèm đường dẫn tệp nếu đã lưu, và câu hỏi chuyển sang `plan-changes`.

### Kiểm chứng

Bằng chứng đã đối chiếu (`tệp:dòng`, trang docs kèm version), nhãn Local/Upstream/Docs/Inference, giả định chưa kiểm chứng. Xác nhận không có mã hay tệp nào ngoài báo cáo bị đổi (`git status`).
