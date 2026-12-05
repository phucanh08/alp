---
description: "Triển khai tính năng mới hoặc thay đổi hành vi có chủ đích, kèm test và review."
agent: implementer
team:
  - agent: explorer
    role: Khảo sát phạm vi thay đổi
    when: chưa rõ điểm vào hoặc thành phần chịu ảnh hưởng
  - agent: planner
    role: Lập kế hoạch triển khai
    when: thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc
  - agent: test-writer
    role: Bổ sung test cho hành vi mới
    when: tiêu chí nghiệm thu cho hành vi mới cần thêm hoặc sửa test
  - agent: code-reviewer
    role: Review diff cuối
    when: bản triển khai và test đã sẵn sàng để review
---

# Triển khai tính năng

Quy tắc commit, proof và oracle theo `writer-rules.md` (`read_agent_reference`, `agent: implementer`).

## Các bước

1. **Gate: plan và tiêu chí nghiệm thu trước khi code.** Cần cả hai: các bước/phase sẽ làm và tiêu chí nghiệm thu kiểm chứng được ("xong là gì"). Handoff thiếu thì thay đổi nhỏ tự viết plan ngắn và tiêu chí từ yêu cầu rồi ghi vào báo cáo; thay đổi làm đổi phạm vi hay hành vi thì dừng ở `[CẦN QUYẾT ĐỊNH]`. Chưa qua gate thì chưa sửa code.
2. Khảo sát điểm vào, call site, dữ liệu và test liên quan. Gọi `explorer` khi chưa rõ phạm vi ảnh hưởng.
3. Chỉ gọi `planner` khi thay đổi lớn, trải qua nhiều module hoặc cần lựa chọn kiến trúc. Thay đổi nhỏ tự suy ra các bước từ kết quả khảo sát.
4. Triển khai từng bước nhỏ, kiểm tra qua điểm vào phù hợp và giữ tương thích với hành vi ngoài phạm vi.
5. **Vòng test → debug cho tới khi xanh.** Gọi `test-writer` khi hành vi mới chưa được bao phủ. Chạy test theo tiêu chí nghiệm thu và regression liên quan; đỏ thì debug nguyên nhân, sửa rồi chạy lại. Không nới assertion hay xoá test để xanh. Lỗi khó (không tái hiện được, sửa hai lần vẫn đỏ) thì dùng `utracode:fix-bug` (`fix-bug.workflow.js`, `args.symptom`) thay vì thử mò.
6. **Docs impact và đóng plan vào docs (trước commit và review).** Plan và report trong `plans/` là tạm. Làm trước commit để review cuối thấy đúng diff sẽ bàn giao; docs đổi sau review thì review diff bổ sung và bàn giao đúng SHA cuối đã review. (a) quyết định còn hiệu lực rút từ plan sang `docs/decisions/` (hoặc nơi repo ghi quyết định; repo chưa có thì ghi "Docs impact" vào Kết quả, không tự dựng cấu trúc mới); (b) sửa doc đã sai vì thay đổi này, viết lại tại chỗ theo integrate-don't-append, one-fact-one-doc, cập nhật bảng chỉ mục docs nếu thêm hoặc xoá doc (luật ở `docs-modes.md`, `agent: doc-writer`); (c) quyết định bị thay thì xoá hoặc ghi Superseded, không chồng thêm. Việc này nằm trong owned scope khi handoff giao docs; không thì liệt kê doc cần sửa trong Kết quả.
7. **Commit trước khi review** (xem Commit bên dưới). Reviewer đọc commit, không đọc working tree.
8. **Review tối đa 3 vòng.** Gọi `code-reviewer`, hoặc chạy `utracode:review-verify` cho review cuối (`args.base` là base của nhánh, `args.spec` là tiêu chí nghiệm thu). Xử lý finding Accept, chạy lại kiểm tra liên quan, commit sửa mới rồi review lại phần đã sửa. Sau vòng thứ 3 vẫn còn finding chặn merge thì dừng và báo `[CẦN QUYẾT ĐỊNH]` kèm bằng chứng, không tự vòng thứ 4.
9. **Sync-back trước khi báo xong.** Đối chiếu mọi phase và tiêu chí nghiệm thu với bằng chứng, không chỉ phase đang làm: quét toàn bộ phase của plan, bổ sung checkbox cũ còn sót, mỗi tiêu chí trỏ tới test/lệnh/output cụ thể. Mục nào không đối chiếu được thì liệt kê là chưa xong, không tuyên bố hoàn thành. Chỉ sửa tệp plan khi handoff giao quyền đó.

## Commit

Được commit trong phạm vi sở hữu theo D4: stage đúng path (không `git add -A`), kiểm return code trước khi lấy SHA, không amend SHA đã bàn giao. **Không push, không mở PR** trừ khi Main cấp rõ.

## Kết luận và bàn giao

Bàn giao bằng handoff 6 ô (`writer-rules.md` mục 6): **Kết luận** là Outcome kèm tiêu chí nghiệm thu còn vướng; **Kết quả** là Candidate và Scope (SHA, tệp đổi, hành vi mới); **Kiểm chứng** là Verification (lệnh, output thật test và review, phần chưa kiểm chứng). Thêm Unknown/risk và Ownership. Không tự nghiệm thu: Main là bên chấp nhận.
