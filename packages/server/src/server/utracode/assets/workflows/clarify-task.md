---
description: "Biến yêu cầu mơ hồ thành Task Contract 6 ô trước khi giao writer. Main tự chạy, không giao Worker."
agent: planner
---

# Làm rõ yêu cầu

**Main tự chạy workflow này** (đọc qua `read_workflow`) và hỏi người dùng trực tiếp. Không giao Worker, vì Worker không có kênh hỏi người dùng. `agent: planner` chỉ để khai báo hợp lệ; Worker nhận việc qua brief mà thiếu ô thì dừng ở `[CẦN QUYẾT ĐỊNH]` kèm ô thiếu, không phỏng vấn.

## Cổng: 6 ô

Chưa đủ 6 ô thì chưa có Task Contract, chưa giao writer. Người dùng ép "cứ làm đi" khi còn ô trống thì vẫn không giao writer; chỉ được giao việc đọc (explorer) để lấy dữ liệu cho ô trống, không đặt placeholder.

| # | Ô | Phải trả lời được | Đổ vào brief |
|---|---|---|---|
| 1 | Outcome | Cuối cùng điều gì phải đúng (một câu, quan sát được)? | Objective |
| 2 | Proof | Outcome quan sát được nào, chứng minh bằng lệnh/artifact nào mà người khác chạy lại được? "Test pass" một mình không phải Proof. | Verification |
| 3 | Scope | Được đổi gì, cấm đổi gì; ràng buộc nào là yêu cầu thật (kèm lý do), cái nào chỉ là cách làm hiện tại? | Owned scope, Excluded, Premise |
| 4 | Context | Đọc gì trước khi làm (tệp, doc, log, lệnh)? | Context |
| 5 | Validation loop | Check rẻ chạy lặp, check đầy đủ chạy cuối? | Verification |
| 6 | Stop/pause | Xong khi nào; dừng hỏi khi nào thay vì tự chế? | Authority, `[CẦN QUYẾT ĐỊNH]` |

Ô chạm boundary (schema, public API, hợp đồng giữa module): ghi ruling hướng đi, hoặc ghi rõ "chưa ruling, writer dừng khi chạm".

## Vòng hỏi

1. Nhắc lại ý định trong một câu.
2. **Tự tra trước, không hỏi điều grep ra được**: `AGENTS.md` và bảng chỉ mục docs của nó (`CLAUDE.md` là fallback), README, test, script, `git log`. Cần đọc rộng thì giao `explorer` chỉ đọc. Tính từ mơ hồ ("production-ready", "sạch") không phải việc khảo sát: hỏi người dùng đo bằng gì.
3. Hỏi **cả vòng trong một tin**, **tối đa 5 câu**, đánh số, mỗi câu một ý và **kèm đáp án đề xuất cùng lý do**. Câu phụ thuộc câu khác để vòng sau. Quá 5 câu thì bỏ câu tra được hoặc để sau.
4. Người dùng trả lời thì cập nhật contract và lặp lại. Đủ 6 ô thì dừng hỏi ngay.

Thứ tự ưu tiên: outcome → proof → cái cấm đụng → context → validation → điều kiện dừng.

| Đề thô | Viết lại |
|---|---|
| "Cải thiện app" | "Dashboard load nhanh hơn ≥25%, hành vi nhìn thấy không đổi; proof: benchmark trước/sau" |
| "Sửa hết bug" | "Suite checkout đang đỏ chuyển xanh; luồng thanh toán hiện có vẫn pass" |

## Task Contract (đầu ra)

```text
TASK CONTRACT
Outcome     <một câu, quan sát được>
Proof       <lệnh + kết quả mong đợi, hoặc artifact>
Scope       may change: <path>   must not change: <path>
Boundary    <boundary bị chạm + ruling, hoặc none>
Constraint  <ràng buộc người dùng đặt + lý do, hoặc none>
Context     <tệp/doc/log/lệnh phải đọc trước>
Validation  during: <lệnh rẻ>   final: <lệnh đầy đủ>
Done when   <điều kiện kiểm được>
Pause if    <điều kiện dừng và hỏi>
Open assumptions     <giả định chưa có nguồn, hoặc none>
Questionable choices <lựa chọn đang dùng đáng chất vấn, hoặc none>
```

Hai dòng cuối không phải ô cổng (vẫn 6 ô).

Đưa contract cho người dùng xác nhận rồi mới giao việc. Nhiều item thì chuyển cho `plan-changes`; một item thì đổ thẳng vào brief giao Worker.

## Anti-pattern

Hỏi thứ grep ra được; hỏi nhỏ giọt một câu mỗi lượt khi các câu độc lập; coi "test pass" hoặc CI xanh là Proof thay cho outcome quan sát được (hoặc khi test chưa tồn tại và chưa nói ai viết); Proof là "review thấy ổn"; ghi cách làm hiện tại vào Constraint khi người dùng không đòi giữ.
