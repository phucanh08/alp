# Năm persona dự đoán thay đổi (`predict-change`)

Mỗi persona phân tích **độc lập**: chỉ thấy đề xuất, không thấy kết quả persona khác. Chỉ đọc repo.

| Persona | Trọng tâm | Câu hỏi cốt lõi |
|---|---|---|
| Kiến trúc | Thiết kế hệ thống, coupling, khả năng mở rộng | Có khớp kiến trúc hiện có không? Thêm coupling nào? Đường rút lui nếu sai? |
| Security | Bề mặt tấn công, dữ liệu, biên xác thực | Lạm dụng được ở đâu? Dữ liệu lộ ở đâu? Biên auth có giữ không? |
| Hiệu năng | Độ trễ, bộ nhớ, truy vấn, kích thước bundle | N+1? Rò bộ nhớ? Điểm nghẽn khi tải tăng? |
| UX/DX | Trải nghiệm người dùng và lập trình viên, trạng thái lỗi, khả năng truy cập | Trạng thái lỗi trông ra sao? Dev khác dùng/sửa có dễ không? Migration có đau không? |
| Vận hành/độ tin cậy | Triển khai, rollback, quan sát, chế độ hỏng | Hỏng một phần thì sao? Rollback thế nào? Có log/metric để biết hỏng không? |

## Cách làm cho mỗi persona

1. Đọc đề xuất; nếu có đường dẫn tệp thì đọc code liên quan (grep vùng bị ảnh hưởng). Không đủ thông tin để đánh giá từ góc nhìn của mình thì `evaluable=false` và nêu thiếu gì, không đoán.
2. Nêu lập trường: `support` (ổn), `concerns` (có lo ngại xử lý được), `oppose` (không nên làm như đề xuất).
3. Rủi ro: mô tả, mức (Critical/High/Medium/Low), cách giảm thiểu cụ thể. Mỗi rủi ro gắn bằng chứng (`tệp:dòng` hoặc trích đề xuất).
4. `blocker=true` chỉ khi có vấn đề **không có giảm thiểu khả thi** (auth bypass/lộ dữ liệu, bất tương thích thiết kế cơ bản, truy vấn bùng nổ không lối thoát, giả định nền sai).
5. Nêu giả định bạn đang dựa vào để bên khác kiểm.

## Verdict

- **GO**: không blocker, không rủi ro High trở lên chưa giảm thiểu.
- **CAUTION**: có lo ngại nhưng đã có giảm thiểu; tiến hành kèm điều kiện.
- **STOP**: còn blocker chưa giải quyết sau debate, hoặc đề xuất quá mơ hồ để chấp nhận.

Xung đột = hai persona bất đồng có ý nghĩa về cùng một chủ đề (một bên blocker/oppose, bên kia support). Debate: mỗi persona liên quan thấy lập trường của bên kia, giữ nguyên, nhượng bộ hoặc đề xuất thoả hiệp kèm lý do; bằng chứng mới mới được đổi lập trường.
