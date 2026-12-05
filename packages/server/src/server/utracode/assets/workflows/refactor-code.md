---
description: "Cải thiện cấu trúc mã và giữ hành vi mà người gọi đang dựa vào."
agent: refactorer
---

# Refactor mã

## Các bước

1. Đọc mã, call site và test để xác định ranh giới thay đổi. Ghi lại kết quả kiểm tra hiện tại cho phần liên quan.
2. Chọn hướng đơn giản nhất phù hợp với cấu trúc repo. Chia thay đổi thành các bước có thể kiểm tra độc lập.
3. Thực hiện từng bước và kiểm tra hành vi sau mỗi thay đổi đáng kể. Cập nhật call site nội bộ khi cấu trúc mới yêu cầu.
4. Duyệt diff cuối, chạy lại kiểm tra ban đầu và kiểm tra các đường vào chịu ảnh hưởng.

## Kết luận và bàn giao

### Kết luận

Nêu mục tiêu cấu trúc đã đạt và hành vi đã xác minh.

### Kết quả

Gửi các thay đổi chính, call site chịu ảnh hưởng và điểm tương thích cần lưu ý cho Main.

### Kiểm chứng

Ghi kết quả kiểm tra trước và sau, cùng những hành vi cần kiểm tra thêm nếu có.
