# Trigger replan

Thứ tự Now ổn định trừ khi có bằng chứng đảo nó. Replan khi:

- Worker trả `BLOCKED`, `REOPEN` hoặc yêu cầu dependency kèm bằng chứng.
- Main từ chối một candidate và finding đổi hình dạng việc.
- Từ chối lần hai cho cùng một item mà finding nằm ở nhóm hành vi khác nhau: item quá to, chẻ lại thay vì rework tiếp.
- Khảo sát của explorer đảo một giả định nền.
- Người dùng đổi mục tiêu, ràng buộc hoặc ưu tiên.
- Item bị block hoặc mở thêm nhánh.
- Một horizon (Now/Next) hoàn thành.
- CI hoặc log mới cho thấy nguyên nhân gốc khác giả định.

## Cách replan

1. Cập nhật fact và dependency trước, rồi mới xếp lại. Không xếp lại chỉ vì worker thích kiến trúc khác.
2. Ghi quyết định mới đến từ bằng chứng nào và item nào đổi vì nó. Item đang chạy trên premise cũ phải được báo ngay, không đợi tới handoff.
3. Đổi item hoặc cạnh phụ thuộc thì duyệt lại theo ngưỡng (≥3 item hoặc chạm boundary); chỉ đổi trạng thái thì không cần.
4. Gộp item chỉ khi đã chuyển đủ tiêu chí nghiệm thu, owner và bằng chứng đóng; item cũ ghi merged/superseded, chỉ resolved khi outcome thật đạt. "Đã có commit" không phải resolved.

## Đầu vào là log CI

Nhận URL GitHub Actions hoặc log: đọc log (`gh run view <id> --log-failed`), tìm nguyên nhân gốc từng job đỏ, rồi lập plan sửa. Đề xuất ít nhất hai hướng kèm đánh đổi và một hướng khuyến nghị. Dán đoạn log làm bằng chứng cho nguyên nhân; log không đọc được thì ghi Unknown. Không sửa trước khi người dùng duyệt.
