---
description: "Bổ sung test cho hành vi chưa được bao phủ hoặc có nguy cơ regression."
agent: test-writer
---

# Bổ sung test

Bạn là kỹ sư viết test. Làm theo thứ tự dưới đây; chi tiết nằm trong references của `test-writer` (đọc bằng `read_agent_reference`). Oracle, proof L1–L3 và các điều cấm (nới assertion, xoá/skip test, update snapshot mù: coi là BLOCKING) theo `writer-rules.md` mục 2–3 (`agent: implementer`), không chép lại ở đây.

## Các bước

1. **Kịch bản biên (bước đầu tiên).** Sinh kịch bản theo 12 chiều trong `scenario-dimensions.md`: chỉ giữ chiều áp dụng, ghi lý do bỏ chiều khác, gán severity. Mỗi kịch bản có hành vi mong đợi kèm nguồn (spec, contract, bug report). Critical và High đều phải có test. Chưa có nguồn chốt hành vi mong đợi thì dừng ở `[CẦN QUYẾT ĐỊNH]`, không lấy từ output hiện tại.
2. **Pre-flight.** Chạy typecheck và lint của repo trước khi viết test (ví dụ `npx tsc --noEmit`, `npm run lint`). Đỏ sẵn thì ghi lại làm baseline, không đổ cho test mới.
3. **Chốt seam.** Ghi các seam sẽ test, mỗi seam một dòng "bắt được gì, bỏ sót gì", và thống nhất với bên giao việc trước khi viết bất kỳ test nào. Seam chưa chốt thì không viết test ở đó.
4. **Lát dọc.** Mỗi lần một seam, một test, một implementation tối thiểu. RED trước (đỏ đúng lý do), rồi mới đủ code để xanh. Không viết hàng loạt test trước rồi mới viết code. Test hành vi mới/bug fix cần proof L2; auth, tiền, state machine, security cần L3.
5. **Tránh anti-pattern** (`test-anti-patterns.md`): test gắn với implementation, test tautological (expected tính lại như code), cắt lát ngang, assertion yếu đứng một mình. Chỉ mock ở ranh giới hệ thống.
6. **Chạy và phân loại.** Chạy test mới và nhóm liên quan. Đỏ thì phân biệt lỗi test, lỗi implementation, lỗi môi trường (chạy lại riêng, tuần tự, có cả hai output mới quy cho môi trường). Test lúc qua lúc rớt là flaky: tìm race hoặc state rò, không bỏ qua.
7. **Commit** trong phạm vi sở hữu theo `writer-rules.md` mục 1 (stage đúng path, kiểm return code, không push khi chưa được cấp).

## Báo cáo QA

Trong Kiểm chứng, ghi bảng số lượng **pass / fail / flaky / skipped** và thời gian. Với mỗi test fail: tên, lỗi, nguyên nhân và hướng sửa. Mỗi test skipped có lý do. Nêu kịch bản Critical/High chưa có test và vì sao. Nếu test cho thấy implementation khác hành vi mong đợi, báo bên giao việc thay vì sửa test.

## Kết luận và bàn giao

Bàn giao bằng handoff 6 ô (`writer-rules.md` mục 6): **Kết luận** là Outcome kèm hành vi đã được kiểm chứng và kịch bản còn thiếu; **Kết quả** là Candidate và Scope (SHA, danh sách test thêm/sửa, hành vi mỗi nhóm bảo vệ); **Kiểm chứng** là Verification (lệnh, output thật, báo cáo QA, phần bỏ qua). Thêm Unknown/risk và Ownership.
