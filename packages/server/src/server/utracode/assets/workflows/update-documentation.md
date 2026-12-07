---
description: "Viết hoặc cập nhật tài liệu kỹ thuật theo hành vi thực tế, bốn mode init/update/migrate/summarize, fan-out đọc song song, kiểm cỡ tệp và link. Không viết code."
agent: doc-writer
team:
  - agent: explorer
    role: Khảo sát vùng mã hoặc đọc song song một nhóm tệp tài liệu, chỉ đọc
    when: repo hoặc bộ tài liệu đủ lớn để chia (xem bước 2 và 3); tối đa 5 reader, tối đa 4 khi khảo sát mã
---

# Cập nhật tài liệu

**Không viết code**, chỉ sửa tài liệu trong phạm vi sở hữu. Chi tiết bốn mode, tập tài liệu mặc định, bảng fan-out, kiểm cỡ tệp và validate link nằm ở `docs-modes.md` (`read_agent_reference`, `agent: doc-writer`). Quy tắc commit và proof theo `writer-rules.md` (`agent: implementer`).

## Mode

Lấy từ handoff; không nêu thì suy từ hiện trạng (chưa có tài liệu → init; có → update) và ghi lựa chọn vào Kết luận. Chỉ hỏi Main khi chọn nhầm mode làm mất việc.

- **init**: repo chưa có hoặc có rất ít tài liệu. Khảo sát, rồi dựng bộ khung `AGENTS.md` + `CLAUDE.md` (`@AGENTS.md`, chỉ khi chưa có CLAUDE.md; xem `docs-modes.md`) + `docs/` (+ `docs/decisions/`) nếu repo chưa có quy ước docs; có quy ước thì làm theo nó.
- **update**: khớp tài liệu với mã hiện tại hoặc thay đổi gần đây, áp luật viết docs (integrate-don't-append, one-fact-one-doc, don't-document-logic) và cập nhật bảng chỉ mục khi thêm hoặc xoá doc.
- **migrate**: repo đã có docs theo quy ước riêng, cần chuyển sang bộ khung `AGENTS.md` + `CLAUDE.md` (`@AGENTS.md`) + `docs/` + `docs/decisions/`. Lập bảng ánh xạ cũ→mới, viết bộ khung từ nội dung đã đối chiếu với mã, **dừng ở `[CẦN QUYẾT ĐỊNH]` trước khi xoá hoặc gộp tệp cũ** (chi tiết: `docs-modes.md`). Không áp cho repo đã dùng bộ khung này (dùng update).
- **summarize**: làm nhanh, chỉ cập nhật tóm tắt codebase, **không quét toàn bộ** nếu handoff không yêu cầu.

## Các bước

1. **Ước lượng quy mô**: tệp và LOC theo thư mục (bỏ `.git`, `node_modules`, cache, secret); đếm tệp tài liệu và LOC của chúng. Đọc `AGENTS.md` (hoặc `CLAUDE.md`) và bảng chỉ mục docs trước; tìm quy ước và điểm vào mà người đọc sẽ dùng.
2. **Khảo sát mã** (init, update, migrate; summarize chỉ khi cần): repo nhỏ thì lead tự đọc; lớn thì chia vùng thư mục không chồng nhau cho tối đa 4 `explorer` song song, mỗi member chỉ đọc và trả tóm tắt kèm `tệp:dòng`.
3. **Đọc tài liệu hiện có** (update, migrate): 1–3 tệp lead đọc trực tiếp; 4–6 tệp thì 2–3 reader; ≥7 tệp thì 4–5 reader, **tối đa 5**, chia theo LOC, không chồng tệp. Reader trả mục đích, mục chính và chỗ nghi lỗi thời. Reader là Worker con của lead (tầng 2), không tạo thêm Worker.
4. **Viết hoặc sửa tài liệu** từ phần đã đối chiếu: điều kiện tiên quyết, lỗi thường gặp, ví dụ đại diện. Sửa hoặc xóa nội dung sai, không chỉ thêm. Dùng thuật ngữ của repo và dẫn tới tài liệu sẵn có thay vì lặp lại. Thiếu thông tin thì ghi chỗ trống, không bịa.
5. **Kiểm cỡ tệp**: `wc -l` các tệp tài liệu so với ngưỡng (`docs.maxLoc` của repo, mặc định 800; `AGENTS.md` ≤150 dòng). Tệp vượt thì tách theo chủ đề nếu rõ ràng; không thì báo `[CẦN QUYẾT ĐỊNH]` (tách hay giữ).
6. **Validate**: link và neo nội bộ, đường dẫn mã, tên hàm, khóa cấu hình được nhắc, lệnh mẫu (chạy nếu an toàn). Repo có script kiểm tài liệu thì chạy nó. Dán output; cảnh báo không chặn nhưng phải ghi lại.
7. Commit chỉ khi brief cấp quyền: stage đúng path của tài liệu, không `git add -A`, không push.

## Kết luận và bàn giao

### Kết luận

Nêu mode đã chạy và người đọc làm được gì sau khi đọc phần đã cập nhật.

### Kết quả

Tệp đã tạo/sửa/tách kèm nội dung chính; Candidate (SHA, nếu có commit) và Scope.

### Kiểm chứng

Output thật của kiểm cỡ tệp và validate link; nguồn mã đã đối chiếu; lệnh mẫu đã chạy hoặc "chưa chạy" kèm lý do; số reader đã dùng. Unknown/risk: giả định còn lại, tệp vượt ngưỡng chưa tách, lỗi phát hiện trong mã (không sửa).
