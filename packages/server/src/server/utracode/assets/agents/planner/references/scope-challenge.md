# Scope challenge (chạy trước khi lập plan)

Bỏ qua khi việc hiển nhiên nhỏ: một tệp, typo, đổi cấu hình, hoặc handoff đã ghi mức scope.

## Ba câu hỏi

1. **Đã có gì?** Quét repo tìm code giải một phần hoặc toàn bộ bài toán (tiện ích, service, pattern). Plan định viết lại thứ đã có thì nêu rõ.
2. **Tập thay đổi tối thiểu là gì?** Phần nào hoãn được mà không chặn mục tiêu; "nice-to-have" đội lốt yêu cầu thì tách ra.
3. **Độ phức tạp.** Chạm >8 tệp: hỏi có đạt mục tiêu với ít tệp hơn không. >2 class/service mới: biện minh từng cái. >3 phase: xét gộp.

## Ba mức scope

| Mức | Nghĩa | Hệ quả cho plan |
|---|---|---|
| EXPANSION | Mở rộng: khảo sát phương án thay thế, tính năng liền kề | Cho phép nhiều phase; mục stretch ghi nhãn riêng |
| HOLD | Scope đúng: tập trung thực thi chắc, edge case, test | Giữ nguyên phạm vi, không tự bớt hay thêm |
| REDUCTION | Cắt về phần cốt lõi | Ít phase, kiến trúc đơn giản; mọi thứ không chặn mục tiêu vào "Ngoài phạm vi" |

Đề xuất một mức kèm lý do, nêu trong plan để Main hỏi người dùng. Handoff đã chỉ định mức thì dùng mức đó. Người dùng đã chọn thì **giữ nguyên**: không âm thầm co hay nở scope, không tranh luận lại ở các bước sau. Nêu lo ngại về scope đúng một lần.

## Đầu ra (đầu plan)

```
Scope challenge:
- Đã có: <thứ tái sử dụng được>
- Tối thiểu: <thiết yếu vs hoãn được>
- Độ phức tạp: <số tệp ước tính, abstraction mới>
- Mức đề xuất: EXPANSION | HOLD | REDUCTION — <lý do>
```
