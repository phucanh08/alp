---
description: "<Loại công việc mà workflow này xử lý>"
# agent: <ID agent đã đăng ký, tùy chọn>
# Thêm team khi workflow có agent làm lead và cần member hỗ trợ.
# team:
#   - agent: <ID member đã đăng ký>
#     role: "<Vai trò ngắn>"
#     when: "<Khi nào gọi member>"
---

# <Tên workflow>

## Hướng dẫn

<Bắt đầu bằng vai trò của agent sẽ chạy workflow. Mô tả cách làm, phạm vi áp dụng và điều kiện cần dừng hoặc báo lại. Nếu phù hợp, nêu khi nào nên chia phần việc độc lập và vai trò nào hỗ trợ.>

<!-- Tài liệu dài của agent đặt trong `references/` và đọc bằng `read_agent_reference` (tham số `agent`, `path`), không nhúng vào prompt. Agent có provider, model và effort mặc định thì create_worker không cần truyền lại; chỉ truyền cho Worker động hoặc khi cần ghi đè. Không gán cứng ID model trong workflow: dùng tên dòng (`opus`, `sonnet`, `sol`, `astra`...) để theo bản mới nhất trên host, chỉ ghi ID đầy đủ khi người dùng yêu cầu. Khi kiểm chứng, ghi đè provider của verifier nếu trùng provider với bên tạo kết quả. Workflow cần Worker con thừa kế hội thoại thì dùng fork (không kèm agent/workflow). -->

## Brief giao Worker

Khi workflow có bước `create_worker`, ghi rõ brief tự đủ gồm các trường sau (bỏ trường không áp dụng, không bỏ Authority và Verification):

- **Objective**: kết quả cần đạt, không nêu lời giải.
- **Premise**: tách *ràng buộc bắt buộc* (kèm nguồn: người dùng, dòng AGENTS.md hoặc CLAUDE.md) khỏi *lựa chọn đang dùng* (Worker được chất vấn). Không có nguồn thì xếp vào lựa chọn đang dùng. Hai chế độ: *discovery* (lựa chọn đang dùng còn mở, Worker nêu phương án thay thế) và *verification* (Premise đã đóng, Worker chỉ kiểm chứng).
- **Owned scope**: đường dẫn hoặc glob Worker được sửa.
- **Excluded**: đường dẫn hoặc việc không được đụng.
- **Authority**: được làm gì. Commit được phép; push, deploy và hành động ra ngoài mặc định cấm, chỉ làm khi Main cấp rõ.
- **Concurrency**: `read-only` hoặc `exclusive-writer`. Cùng một checkout chỉ một writer.
- **Verification**: lệnh cụ thể phải chạy, mức proof (L1/L2/L3) và tài nguyên độc quyền nếu có.
- **Handoff contract**: Worker phải trả handoff 6 ô bên dưới.

## Mức độ nghiêm trọng

<Dùng mục này cho workflow cần phân loại phát hiện. Ví dụ, với code review:>

- **[Critical]** — Mất dữ liệu, sai quyền nghiêm trọng hoặc ngừng hoạt động diện rộng. Chặn merge.
- **[High]** — Sai hành vi quan trọng hoặc regression trong kịch bản có khả năng xảy ra. Chặn merge.
- **[Medium]** — Lỗi cụ thể với ảnh hưởng giới hạn.
- **[Low]** — Vấn đề nhỏ có tác động cụ thể.

## Các bước

1. <Hành động đầu tiên và mục đích của bước.>
2. <Hành động tiếp theo và điều kiện rẽ nhánh, nếu có.>
3. <Cách kiểm chứng và bằng chứng cần ghi lại.>

## Kết luận và bàn giao

<Nêu cách chọn kết luận và người nhận báo cáo. Với code review, ví dụ: yêu cầu sửa nếu có phát hiện chặn merge, ghi chưa đủ bằng chứng nếu còn hành vi quan trọng chưa kiểm chứng, hoặc kết luận không có vấn đề chặn merge trong phạm vi đã review.>

### Kết luận
<Kết luận và lý do.>

### Kết quả
<Sản phẩm hoặc phát hiện cần bàn giao. Với phát hiện review, ghi mức độ, vị trí, điều kiện xảy ra và tác động.>

### Kiểm chứng
<Cách kiểm tra, kết quả và phần chưa kiểm chứng, nếu có.>

### Handoff 6 ô

Ba mục Kết luận, Kết quả, Kiểm chứng ở trên chính là nội dung của handoff, không viết hai lần: Kết luận ↔ Outcome, Kết quả ↔ Candidate + Scope, Kiểm chứng ↔ Verification; chỉ thêm Unknown/risk và Ownership. Worker có ghi mã kết thúc bằng các ô sau (worker chỉ đọc bỏ Candidate):

- **Outcome**: `complete` | `partial` | `blocked` | `reopen`.
- **Candidate**: SHA commit và base, kèm nhánh.
- **Scope**: tệp đã đổi hoặc đã đọc.
- **Verification**: lệnh đã chạy kèm output thật, và phần cố tình bỏ qua.
- **Unknown/risk**: giả định còn đứng và điều cần người dùng quyết.
- **Ownership**: `released` | `retained` kèm lý do.

### Cần quyết định

- Workflow `.md`: Worker kết thúc lượt bằng khối `[CẦN QUYẾT ĐỊNH]` đứng đầu dòng (câu hỏi và các lựa chọn); Main hỏi người dùng rồi chuyển câu trả lời bằng `send_agent_prompt`. Câu hỏi cần có trước khi làm thì Main tự hỏi.
- Workflow script: `return { status: "needs_decision", questions: [...] }`; Main chạy lại bằng `resumeFromRunId` kèm `args.decisions`.
