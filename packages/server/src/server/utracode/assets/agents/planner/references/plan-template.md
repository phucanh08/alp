# Mẫu plan

Plan là bản đồ tạm, không phải candidate: không commit trừ khi handoff giao. Plan và report ghi vào `plans/` là tạm; quyết định còn hiệu lực phải sang docs bền vững (ví dụ `docs/decisions/`) trước khi đóng plan. Ô chưa biết ghi `?`, không xoá cột.

## 1. Mẫu bảng item

Mỗi item là một brief tương lai. Item là **lát dọc**: cắt trọn một đường từ đầu vào tới hành vi quan sát được (dữ liệu + logic + test), không chẻ theo tầng. Item nhỏ nhất vẫn kiểm chứng độc lập được, vừa một context. Cấm item kiểu "cải thiện kiến trúc", "xử lý edge case", "test hết".

```
# <outcome> · base `<sha>` · <YYYY-MM-DD HH:mm>
Outcome & evidence: <kết quả quan sát được> — <lệnh/đo chứng minh>
Docs impact: <doc cần sửa; quyết định nào sẽ thành ADR> | none
Scope challenge: <HOLD | REDUCTION | EXPANSION> — <lý do>
```

| ID | Result | Vai/write | Phạm vi + contract | Boundary | Test seam | Done evidence | Blocked by | State |
|---|---|---|---|---|---|---|---|---|
| F1 | … | Engineer / write | <hành vi hứa, input hợp lệ, state, ownership, biểu diễn lỗi, test chứng minh> (gợi ý: `path`) | không / chạm X, ruling ở đâu | <hành vi/giao diện cao nhất test gọi> (gợi ý: `hàm(...)`) | lệnh | — | ready |

- **Phạm vi + contract**: plan khoá contract, không khoá implementation. Path và tên hàm chỉ là *gợi ý*; writer chọn path/hàm khác mà giữ contract thì không sai. Khi viết brief, Main/writer đổi phạm vi mô tả thành path/glob cho `Owned scope`.
- **Bỏ bước này có hại gì?**: mỗi item ghi một câu; không nêu được hại cụ thể thì gộp hoặc xoá item.
- **Code tạm** (adapter, compat, flag): ghi intent, hạn dùng và test chứng minh sẽ xoá; xếp cạnh expand → migrate → contract bên dưới.
- **Test seam**: hành vi/giao diện cao nhất mà test gọi (tên hàm chỉ là gợi ý). Ưu tiên seam sẵn có, càng ít càng tốt; seam mới thì nêu để người dùng thấy.
- **Blocked by**: chỉ ghi dependency có nguyên nhân cụ thể ("A blocks B vì B dùng interface A tạo"), không từ sở thích kiến trúc.
- **State**: ready · blocked · in progress · candidate · accepted.
- Dòng **Chẻ** cho từng item: "không dấu hiệu" | "<dấu hiệu> → chẻ" | "<dấu hiệu> — không chẻ, ruling ở `<sha>`". Dấu hiệu chẻ: cần ruling chưa chốt; chạm >1 boundary; done evidence gồm >2 nhóm hành vi độc lập; có bước chờ người/thiết bị (tách thành item riêng, chạy song song với phần viết).

### Refactor diện rộng: expand → migrate → contract

Một thay đổi cơ học mà blast radius lan khắp codebase (đổi tên, đổi kiểu symbol dùng chung) không chẻ dọc được. Xếp: **expand** (thêm dạng mới cạnh dạng cũ, không gì vỡ) → **migrate** từng đợt theo blast radius (mỗi package/thư mục một item, bị chặn bởi expand, CI xanh giữa các đợt) → **contract** (xoá dạng cũ, bị chặn bởi mọi đợt migrate). Nếu các đợt không xanh riêng được thì dùng nhánh tích hợp chung và item "tích hợp + verify" cuối cùng.

### Now / Next / Later và writer lease

- **Now**: 1–2 item ready, giao ngay được. **Next**: mở khoá bởi Now, kèm điều kiện rẽ nhánh. **Later**: hợp lệ nhưng sắp lại được; item suy đoán để đây hoặc bỏ.
- **Mỗi checkout tối đa một writer.** Việc song song chỉ đọc (explorer, reviewer, planner), hoặc chạy trên worktree riêng do Main tạo trước, owned scope không giao nhau, contract interface dùng chung đã nằm trong brief. Không có worktree thì đó là xếp hàng, ghi thẳng như vậy.
- Mọi thứ tự không hiển nhiên có một câu nhân–quả ("Làm M trước F vì thiệt hại đang tiếp diễn và M chặn được hôm nay").

### Duyệt

Plan có **≥3 item** hoặc item **chạm boundary** (schema, public API, hợp đồng giữa module) thì kết thúc bằng `[CẦN QUYẾT ĐỊNH]` hỏi độ chẻ, cạnh phụ thuộc, test seam; **chưa giao writer đầu tiên** trước khi người dùng duyệt. Item chỉ đọc chạy trước được.

## 2. Mẫu spec ngắn

Dùng khi việc cần chốt hợp đồng trước khi chẻ item. Tổng hợp từ những gì đã biết, không phỏng vấn lại. Không ghi đường dẫn tệp hay snippet (nhanh cũ), trừ snippet từ prototype mã hoá quyết định chính xác hơn lời (state machine, schema, kiểu dữ liệu).

```
## Vấn đề
<người dùng gặp gì, từ góc nhìn họ>
## Giải pháp
<người dùng sẽ thấy gì thay đổi>
## User stories
1. Là <actor>, tôi muốn <tính năng>, để <lợi ích>
## Quyết định triển khai
<module xây/sửa, interface, schema, API contract, quyết định kiến trúc>
## Quyết định test
<test hành vi bên ngoài, không test chi tiết cài đặt; module nào được test; prior art trong repo; seam>
## Ngoài phạm vi
<thứ cố ý không làm>
```
