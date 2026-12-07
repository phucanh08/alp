# Test tốt, anti-pattern, seam và mock

## Test tốt

Test kiểm hành vi qua giao diện công khai, không kiểm chi tiết cài đặt. Code đổi hẳn mà hành vi không đổi thì test không được đỏ. Test đọc như đặc tả ("người dùng thanh toán được với giỏ hợp lệ"), mỗi test một khẳng định logic, tên mô tả **cái gì** không phải **làm thế nào**.

## Seam: chỗ đặt test

Seam là ranh giới công khai nơi quan sát được hành vi mà không chui vào trong. **Thống nhất seam trước khi viết test.** Ghi seam cần test, mỗi seam một dòng "bắt được gì, bỏ sót gì", chốt với bên giao việc (Main hoặc lead). Không viết test ở seam chưa chốt. Seam chưa rõ hoặc cần đổi giao diện để test được thì báo `[CẦN QUYẾT ĐỊNH]`.

## Anti-pattern

- **Gắn với implementation**: mock collaborator nội bộ, test private method, kiểm qua đường vòng (query DB thay vì dùng giao diện), assert số lần gọi hay thứ tự. Dấu hiệu: refactor mà hành vi không đổi, test vẫn đỏ.
- **Tautological**: expected được tính lại đúng như code tính (`expect(add(a,b)).toBe(a+b)`, snapshot sinh từ chính output). Test qua theo cách xây dựng và không bao giờ bất đồng với code. Expected phải là literal biết trước hoặc ví dụ tính tay có nguồn.
- **Cắt lát ngang**: viết toàn bộ test trước rồi toàn bộ code sau. Test chỉ kiểm hình dạng tưởng tượng, mù với thay đổi thật. Làm **lát dọc**: một test, một implementation, lặp lại; mỗi test là một tracer bullet phản hồi điều lần trước vừa học.
- **Assertion yếu đứng một mình**: `!= null`, `length > 0`, `status != 500`.
- **Test phụ thuộc thứ tự hay state chung**, dữ liệu không dọn.

## Vòng lát dọc

1. RED trước: viết test fail đúng lý do (xem `writer-rules.md` mục 2, proof L1–L3).
2. Chỉ viết vừa đủ code để qua. Không đoán trước test sau, không thêm tính năng đầu cơ.
3. Một seam, một test, một implementation tối thiểu mỗi vòng.
4. Refactor không thuộc vòng này; để cho giai đoạn review.

## Khi nào mock

Chỉ mock ở **ranh giới hệ thống**: API ngoài (thanh toán, email), DB (ưu tiên DB test), thời gian/ngẫu nhiên, đôi khi file system. Không mock class/module của mình hay collaborator nội bộ.

Thiết kế dễ mock: truyền dependency vào thay vì tạo bên trong; dùng giao diện kiểu SDK (mỗi thao tác ngoài một hàm) thay vì một fetcher chung có nhánh điều kiện. Mỗi mock trả một hình dạng, không cần logic trong setup.

## Flaky và bị bỏ qua

Test lúc qua lúc rớt là race hay state rò, không phải "chịu được". Chạy lại riêng và tuần tự để xác nhận. Test bị skip phải có lý do ghi rõ; skip che lỗi là BLOCKING.
