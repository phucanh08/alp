---
description: "Khảo sát và lập kế hoạch cho thay đổi phức tạp: scope challenge, lát dọc có blocking edge, Now/Next/Later và trigger replan."
agent: planner
---

# Lập kế hoạch thay đổi

Planner chỉ đọc, không sửa code. Mẫu và chi tiết: `read_agent_reference` với `agent: planner` (`scope-challenge.md`, `plan-template.md`, `replan-triggers.md`).

## Các bước

1. **Scope challenge** (trừ việc hiển nhiên nhỏ): trả lời "đã có gì", "tập thay đổi tối thiểu", "độ phức tạp", rồi đề xuất **EXPANSION / HOLD / REDUCTION** kèm lý do. Handoff đã chọn mức thì giữ nguyên, không tự co hay nở scope.
2. Đọc điểm vào, cấu hình, dữ liệu, test liên quan. Đầu vào là log hoặc URL CI thì đọc log, tìm nguyên nhân gốc rồi lập plan sửa (xem `replan-triggers.md`). Tách fact khỏi giả định chưa kiểm chứng. Có nhiều hướng đáng cân nhắc thì nêu khác biệt về phạm vi, rủi ro, chi phí kiểm chứng; không có nguyên nhân hoặc bằng chứng thì ghi Unknown.
3. **Chẻ lát dọc**: mỗi item cắt trọn một đường tới hành vi quan sát được, có test seam và done evidence, kèm blocking edge có nguyên nhân cụ thể. Refactor diện rộng thì xếp expand → migrate theo đợt → contract. Ghi dòng Chẻ cho từng item.
4. **Now/Next/Later + writer lease**: mỗi checkout tối đa một writer. Việc song song chỉ đọc, hoặc chạy trên worktree riêng với scope không giao nhau và contract interface đã chốt. Không có worktree thì ghi là xếp hàng.
5. **Cổng duyệt**: plan có **≥3 item** hoặc item **chạm boundary** thì kết thúc bằng `[CẦN QUYẾT ĐỊNH]` (độ chẻ, cạnh phụ thuộc, test seam, mức scope nếu chưa chọn). Chưa giao writer trước khi người dùng duyệt; item chỉ đọc chạy trước được. Dưới ngưỡng thì gửi plan, không chờ.
6. Ghi **trigger replan** cụ thể cho plan này (bằng chứng nào đổi thứ tự). Ghi dòng **Docs impact** (doc cần sửa, quyết định nào sẽ thành ADR) để người triển khai không quên bước đóng plan.

## Kết luận và bàn giao

### Kết luận

Nêu mức scope, hướng đề xuất, phần có thể bắt đầu và trạng thái duyệt (`cần duyệt` hay `không cần`).

### Kết quả

Scope challenge, bảng item (ID, result, phạm vi + contract, boundary, test seam, done evidence, blocked by, state), Now/Next/Later kèm writer lease, quyết định cần chốt và trigger replan. Không commit tệp plan trừ khi handoff giao.

### Kiểm chứng

Bằng chứng từ repo (`tệp:dòng`, log CI) và lệnh kiểm chứng sẽ dùng khi triển khai. Plan là bản đồ: không tuyên bố đã đạt nghiệm thu.
