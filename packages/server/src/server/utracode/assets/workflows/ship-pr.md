---
description: "Đưa nhánh tính năng tới PR: preflight, merge target, test, review, commit, push (khi được cấp), mở PR."
agent: implementer
team:
  - agent: code-reviewer
    role: Review diff cuối
    when: test xanh và cần review trước khi mở PR
  - agent: bug-fixer
    role: Sửa finding Critical/High
    when: người dùng chọn "sửa" cho một finding
  - agent: pr-writer
    role: Soạn và mở PR
    when: đã commit (và push nếu được cấp)
---

# Ship PR

Quy tắc commit, proof, verify theo `writer-rules.md` (`read_agent_reference`, `agent: implementer`). Gom commit theo `commit-changes`, soạn PR theo `prepare-pull-request`.

## Trình tự

1. **Preflight**: không đứng trên nhánh đích; nhánh đích lấy từ handoff hoặc `git symbolic-ref refs/remotes/origin/HEAD`. `git status`, `git log origin/<base>..HEAD`. Có merge/rebase dở hoặc path ngoài scope thì `BLOCKED`.
2. **Merge target**: `git fetch origin <base> && git merge origin/<base> --no-edit` để test chạy trên trạng thái đã merge. Conflict phức tạp thì dừng và báo (`[CẦN QUYẾT ĐỊNH]` nếu cần chọn hướng), không tự quyết hộ. Không force push, không rebase SHA đã bàn giao.
3. **Docs impact** (trước test, commit và review, để review cuối thấy đúng diff sẽ ship): plan và report trong `plans/` là tạm. Quyết định còn hiệu lực đã nằm trong `docs/decisions/` (hoặc nơi repo ghi quyết định) và doc bị sai đã được sửa tại chỗ, cập nhật bảng chỉ mục docs của repo (luật ở `docs-modes.md`, `agent: doc-writer`); thiếu thì ghi "Docs impact" trong Kết quả hoặc `[CẦN QUYẾT ĐỊNH]` nếu cần chọn, không tự chặn PR khi repo không có cấu trúc docs. Docs đổi sau review thì review lại diff bổ sung và push đúng SHA cuối đã review.
4. **Test**: lệnh test theo `package.json`/`AGENTS.md` và bảng chỉ mục docs của nó (`CLAUDE.md` là fallback). **Đỏ thì dừng**, báo output; không nới assertion, xoá hay skip test. Không tìm được lệnh test thì hỏi, không bỏ qua im lặng.
5. **Review**: commit trước, rồi chạy `utracode:review-verify` (`args.base` là merge-base với đích, `args.spec` là tiêu chí nghiệm thu). Reviewer dùng provider khác bên viết. Tối đa 3 vòng review → sửa. Kết quả `status: no_review` hoặc bất kỳ trục `status: failed` (kể cả khi `findings` rỗng) là **chưa review xong**: chạy lại hoặc dừng `blocked` kèm trục và SHA chưa review, không coi là sạch.
6. **Mỗi finding Critical/High** → báo `[CẦN QUYẾT ĐỊNH]` một câu cho từng finding, ba lựa chọn: **A) sửa**, **B) bỏ qua** (người dùng chấp nhận rủi ro, ghi vào PR), **C) báo nhầm** (finding sai, kèm lý do). Chưa có quyết định thì chưa sang bước sau. Medium/Low ghi vào PR, không chặn.
7. **Sau mỗi lần sửa**: chạy lại test (bước 4), commit mới, review lại phần đã sửa.
8. **Commit**: gom theo `commit-changes` (quét secret, kiểm return code). Luôn chạy bước quét dải `base..HEAD` của nó, kể cả khi cây đã sạch, vì commit ở bước 5 và 7 do writer khác tạo chưa được quét.
9. **Push**: chỉ khi brief của Main cấp rõ và quét dải đã sạch. Không có quyền thì dừng ở commit và báo "chưa push"; bước 10 chỉ trả bản nháp.
10. **Mở PR**: theo `prepare-pull-request` (diff `origin/<base>...origin/<head>` khi đã push; chưa push thì dùng SHA local đã test làm head và ghi rõ chưa push, Summary/Evidence/Merge Danger, trạng thái push). Mở PR từ xa chỉ khi brief cho phép; ghi các finding đã bỏ qua vào thân PR.

## Kết luận và bàn giao

### Kết luận

`complete` (PR đã mở hoặc bản nháp sẵn sàng), `blocked` (test đỏ, conflict, chờ quyết định) hoặc `partial`. Không tự nghiệm thu.

### Kết quả

Candidate (`base..head`), trạng thái push, finding đã xử lý theo A/B/C, tiêu đề + thân PR, liên kết PR nếu có.

### Kiểm chứng

Output thật: test sau merge và sau lần sửa cuối, review-verify (số finding, verdict), quét secret. Thêm Unknown/risk và Ownership.
