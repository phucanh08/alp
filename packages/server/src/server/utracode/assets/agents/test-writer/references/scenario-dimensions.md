# Kịch bản biên: 12 chiều

Bước đầu tiên của `write-tests`, trước khi viết test. Không chiều nào áp dụng cho mọi tính năng: chọn chiều liên quan, bỏ chiều không liên quan và ghi lý do bỏ.

| # | Chiều | Tìm gì |
|---|---|---|
| 1 | Loại người dùng | admin, khách, bị cấm, người mới, bot |
| 2 | Giá trị cực đoan của input | rỗng, null, dài tối đa, unicode, ký tự đặc biệt, chuỗi tiêm lệnh |
| 3 | Thời điểm | truy cập đồng thời, race, timeout, mạng chậm, bão retry |
| 4 | Quy mô | 0, 1, rất nhiều phần tử; biên phân trang |
| 5 | Chuyển trạng thái | lần đầu dùng, bỏ giữa chừng, tiếp tục sau crash, hoàn thành một phần |
| 6 | Môi trường | CPU yếu, múi giờ/locale khác, proxy, không JS |
| 7 | Lỗi dây chuyền | DB sập, API timeout, đầy đĩa, OOM, ghi dở |
| 8 | Phân quyền | token hết hạn, sai vai trò, link công khai, CORS, CSRF, leo quyền |
| 9 | Toàn vẹn dữ liệu | bản ghi trùng, tham chiếu mồ côi, sai mã hoá, migration đồng thời |
| 10 | Tích hợp | webhook phát lại, lệch phiên bản API, bên thứ ba sập, hợp đồng trôi |
| 11 | Tuân thủ | yêu cầu xoá dữ liệu, thiếu audit log, lộ PII |
| 12 | Logic nghiệp vụ | giá 0/âm, chồng mã giảm, hoàn tiền sau giao một phần, hạn mức gói miễn phí |

## Cách làm

1. Đọc code hoặc mô tả tính năng. Đánh dấu chiều áp dụng, ghi lý do cho chiều bị bỏ.
2. Mỗi chiều áp dụng: 3–5 kịch bản, mỗi kịch bản có **hành vi mong đợi lấy từ spec/contract**, không từ code đang chạy (xem `writer-rules.md` mục 3).
3. Gán severity:

| Mức | Nghĩa |
|---|---|
| Critical | Mất dữ liệu, lộ bảo mật, bỏ qua auth, hỏng ngầm |
| High | Tính năng hỏng với một nhóm người dùng, dữ liệu không nhất quán |
| Medium | UX giảm, lỗi phục hồi được nhưng không báo người dùng |
| Low | Lỗi nhỏ, cảnh báo không chặn |

4. Chọn test để viết theo severity: Critical/High đều có test; Medium chọn theo chi phí; Low bỏ qua trừ khi rẻ.

## Bảng kết quả

```
Chiều đã phân tích: [danh sách]
Chiều bỏ qua: [danh sách + lý do]

| # | Chiều | Kịch bản | Severity | Hành vi mong đợi (nguồn) |
|---|---|---|---|---|

Tổng: Critical N, High N, Medium N, Low N (X chiều)
```

Không dùng cho thay đổi một dòng, chỉnh giao diện, hoặc code ổn định đã được test kỹ.
