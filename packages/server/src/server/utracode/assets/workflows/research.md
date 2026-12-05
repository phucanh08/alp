---
description: "Nghiên cứu một câu hỏi kỹ thuật chỉ từ nguồn gốc (docs chính thức, source, spec), trích nguồn từng ý, báo cáo ghi vào plans/reports/ của repo đích."
agent: explorer
team:
  - agent: doc-writer
    role: Ghi báo cáo đã duyệt nguyên văn vào plans/reports/ của repo đích
    when: lead đã có nội dung báo cáo và brief yêu cầu lưu thành tệp
---

# Research

**Lead: `explorer`** (chỉ đọc, model mặc định của agent). Lý do: việc là đọc nguồn và gắn nhãn bằng chứng, rẻ và đủ dùng; luật nhãn và "không thấy ≠ không có" đã nằm sẵn ở `explorer` (`recon-protocol.md`, `read_agent_reference`, `agent: explorer`). Câu hỏi cần phán đoán kiến trúc thì dùng `brainstorm`, không dùng workflow này.

**Ai ghi tệp**: `explorer` không có Write/Edit, nên lead **không ghi**; lead trả toàn bộ nội dung báo cáo trong handoff. Tệp do `doc-writer` ghi nguyên văn khi brief yêu cầu lưu (lead gọi như member, hoặc Main giao sau). Lý do: giữ lead chỉ đọc và tách người nghiên cứu khỏi người ghi để báo cáo không bị sửa ý khi ghi. Không có yêu cầu lưu thì chỉ trả nội dung.

## Nguồn

Chỉ nguồn gốc: docs chính thức, mã nguồn (repo gốc, tag đúng version), spec/RFC, API của chính bên sở hữu, changelog và release notes. Mỗi khẳng định phải lần về nguồn sở hữu nó, không dùng bài viết thứ cấp thay cho nguồn. Bài thứ cấp (blog, Q&A) chỉ dùng làm manh mối tìm nguồn gốc và ghi rõ nếu không xác nhận được. Repo của người dùng là bằng chứng `Local` (đọc `AGENTS.md` và bảng chỉ mục docs trước, `CLAUDE.md` là fallback) cho câu hỏi "đang làm gì", không thay cho docs.

## Các bước

1. **Phạm vi**: viết câu hỏi thành một câu kiểm được, thuật ngữ chính, mức mới cần có (version nào, ngày nào), mức sâu. Câu hỏi mơ hồ thì dừng báo `[CẦN QUYẾT ĐỊNH]` nêu cách hiểu; không đoán.
2. **Thu thập, tối đa khoảng 5 lượt tìm/đọc** (mỗi lượt tìm hoặc fetch tính một). Chọn lượt có giá trị nhất trước: trang docs chính thức đúng version, rồi mã nguồn hoặc spec, rồi changelog. Chạy độc lập song song. Hết lượt mà vẫn thiếu thì ghi phần thiếu vào Unresolved, không kéo dài.
3. **Đối chiếu**: khẳng định quan trọng cần ≥2 chỗ độc lập, hoặc một nguồn gốc rõ ràng. Ghi version và ngày của nguồn; docs lệch version so với repo thì nói. Nguồn mâu thuẫn thì nêu cả hai và nguồn nào thẩm quyền hơn. CVE/advisory và deprecation nếu liên quan.
4. **Tổng hợp**, mỗi ý một nhãn `Docs`/`Upstream`/`Local`/`Inference` kèm trích nguồn (URL hoặc `tệp:dòng`, version, ngày truy cập). Ý không có nguồn gốc là `Inference` và nói rõ.
5. **Báo cáo** ngắn, đi thẳng vào việc:
   - Câu hỏi và kết luận trả lời (2–4 câu).
   - Phát hiện chính, mỗi ý kèm nhãn và nguồn.
   - So sánh các lựa chọn (nếu có), bảng ngắn.
   - Khuyến nghị và bước tiếp theo, rủi ro, bẫy thường gặp.
   - Phương pháp: số nguồn, khoảng ngày, từ khóa đã tìm.
   - **Unresolved questions** ở cuối.
6. **Lưu**: theo yêu cầu, `doc-writer` ghi vào `plans/reports/` của **repo đích** (repo đang làm việc, theo quy ước đặt tên có sẵn; chưa có thì `research-<yymmdd>-<slug>.md`). `plans/reports/` là tạm (thường gitignore): kết luận cần bền vững thì chuyển sang docs của repo, không dẫn báo cáo như tài liệu. Ghi xong thì kiểm tệp tồn tại và nội dung khớp bản lead trả; không commit trừ khi brief cho phép.

## Kết luận và bàn giao

Handoff 6 ô; lead chỉ đọc nên bỏ Candidate.

### Kết luận

Câu trả lời cho câu hỏi và mức tin cậy.

### Kết quả

Toàn bộ nội dung báo cáo (hoặc đường dẫn tệp đã ghi) kèm danh sách nguồn.

### Kiểm chứng

Các nguồn đã mở (URL/`tệp:dòng`, version), số lượt tìm đã dùng, phần không xác nhận được nguồn gốc, và nếu đã ghi tệp thì `ls -l` đường dẫn đó.
