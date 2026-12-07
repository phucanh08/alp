---
description: "Rà soát diff trước khi merge theo hai trục tách riêng (Spec và Chất lượng) cộng adversarial, tập trung vào lỗi hành vi, regression và bằng chứng từ test."
agent: code-reviewer
team:
  - agent: explorer
    role: Scout tìm call site và lần theo luồng dữ liệu
    when: phạm vi review rộng và cần khảo sát các luồng liên quan
  - agent: verifier
    role: Thử refute các finding của reviewer
    when: lead đã gom toàn bộ finding Critical, High và Medium vào một batch
---

# Code review

Review theo commit (merge-base/SHA), không đọc working tree. Muốn chạy tự động cả ba lượt song song và verify chéo provider thì dùng `utracode:review-verify` (`args.base`, `args.spec`). Chi tiết từng trục nằm trong references của `code-reviewer`.

## Mức độ nghiêm trọng

- **[Critical]** — Có đường dẫn thực tế tới mất dữ liệu, sai quyền truy cập nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.
- **[High]** — Sai hành vi quan trọng hoặc regression trong tình huống có khả năng xảy ra. Chặn merge.
- **[Medium]** — Lỗi có tác động cụ thể trong phạm vi giới hạn.
- **[Low]** — Vấn đề nhỏ với tác động xác định được. Bỏ qua nhận xét thuần sở thích.

## Các bước

1. Xác định base, diff, danh sách commit và hành vi cần giữ theo handoff. Base không resolve được hoặc diff rỗng thì dừng, báo bên giao việc, không kết luận sạch.
2. **Trục Spec** (`spec-compliance.md`). Lấy spec từ handoff, hoặc issue/plan được nhắc trong commit. Đối chiếu từng yêu cầu: thiếu (MISSING), làm thừa (EXTRA), làm sai (WRONG), mỗi finding trích dòng spec. Không có spec thì bỏ trục này và ghi "no spec".
3. **Trục Chất lượng** (`smell-baseline.md`). Chuẩn của repo trước, smell baseline của Fowler sau; smell luôn là judgement call và chuẩn repo thắng. Hai trục báo riêng, không trộn hay xếp hạng lại; có thể giao `explorer` làm scout cho từng trục.
4. **Adversarial có scope gate** (`adversarial-scope-gate.md`). Bỏ khi diff ≤2 tệp, ≤30 dòng và không đụng auth, deps, schema (ghi "Adversarial: skipped (below threshold)"); ngược lại phá code theo các hướng trong reference.
5. **Drift checklist** (`drift-checklist.md`) khi review handoff của writer: SHA có tồn tại không, commit có ra ngoài scope không, verification có output thật không.
6. Gọi `create_worker` một lần với `agent: "verifier"` gửi toàn bộ finding Critical, High và Medium của mọi trục trong một batch (verifier khác provider với reviewer). Không có finding Medium trở lên thì bỏ bước này; Low không vào batch.
7. **Adjudicate** từng finding: Accept (lỗi thật, phải sửa), Reject (dương tính giả, ghi lý do), Defer (thật nhưng rủi ro thấp, ghi để theo dõi). Verdict `refuted` thì Reject; nếu bất đồng với verdict, tự kiểm tra thêm một lần và ghi bằng chứng nếu xác nhận lại. Mỗi lần review tối đa một vòng gọi `verifier`.

## Kết luận và bàn giao

Chọn kết luận: **Yêu cầu sửa** khi có finding Critical hoặc High được Accept (verdict `confirmed` hoặc do lead tự xác nhận bằng bằng chứng); **Chưa đủ bằng chứng** khi thiếu bằng chứng về hành vi quan trọng mà chưa đủ căn cứ yêu cầu sửa; còn lại ghi **Không có vấn đề chặn merge trong phạm vi đã review**. Bàn giao theo handoff 6 ô của template (reviewer chỉ đọc nên bỏ Candidate): **Kết luận** là Outcome, **Kết quả** là Scope kèm finding, **Kiểm chứng** là Verification, thêm Unknown/risk và Ownership.

### Kết quả

Trình bày theo trục: mục **Spec**, mục **Chất lượng**, mục **Adversarial** (hoặc "skipped"). Mỗi finding gồm ID, **[Severity]**, nhãn verify (**đã kiểm chứng**/**chưa kiểm chứng**), vị trí `tệp:dòng`, điều kiện xảy ra, tác động, phán quyết Accept/Reject/Defer và hướng sửa nếu đã rõ. Spec thì trích dòng spec.

### Kiểm chứng

Ghi lệnh hoặc phương pháp đã dùng, kết quả quan sát, số finding `refuted` đã loại cùng lý do ngắn, kết quả drift checklist (nếu chạy) và giới hạn của phần review.
