# Trục chất lượng: chuẩn của repo trước, smell baseline sau

Trục này trả lời "code có theo chuẩn của repo không". Nó tách khỏi trục Spec: không trộn finding, không xếp hạng lại giữa hai trục.

## Thứ tự áp dụng

1. **Chuẩn của repo.** Tìm mọi tệp ghi cách viết code (`CODING_STANDARDS.md`, `CONTRIBUTING.md`, `AGENTS.md`, `CLAUDE.md`, ADR, lint config). Vi phạm chuẩn đã ghi là finding cứng; trích tệp và dòng quy tắc.
2. **Smell baseline** (bên dưới). Dùng khi repo không ghi gì, hoặc để bổ sung.

Hai luật ràng buộc baseline:

- **Repo thắng.** Chuẩn đã ghi cho phép điều baseline sẽ gắn cờ thì bỏ smell đó.
- **Luôn là judgement call.** Mỗi smell là heuristic ("có thể là Feature Envy"), không phải vi phạm cứng. Bỏ qua điều linter hay type checker đã bắt.

## 12 smell (Fowler, *Refactoring* ch.3)

Dạng: *nhận ra* → *hướng sửa*.

- **Mysterious Name**: tên không nói hàm/biến làm gì hay chứa gì. → đổi tên; không tìm được tên đúng thì thiết kế đang mờ.
- **Duplicated Code**: cùng một logic xuất hiện ở nhiều hunk hoặc tệp trong thay đổi. → tách phần chung, gọi từ cả hai nơi.
- **Feature Envy**: method đọc dữ liệu của đối tượng khác nhiều hơn của chính nó. → chuyển method sang chỗ có dữ liệu.
- **Data Clumps**: vài field/tham số luôn đi cùng nhau. → gói thành một kiểu.
- **Primitive Obsession**: primitive hoặc string đóng vai khái niệm miền đáng có kiểu riêng. → tạo kiểu nhỏ cho khái niệm đó.
- **Repeated Switches**: cùng chuỗi `switch`/`if` trên cùng một kiểu lặp ở nhiều nơi. → polymorphism hoặc một map dùng chung.
- **Shotgun Surgery**: một thay đổi logic buộc sửa rải rác nhiều tệp. → gom phần hay đổi cùng nhau vào một module.
- **Divergent Change**: một tệp bị sửa vì nhiều lý do không liên quan. → tách để mỗi module đổi vì một lý do.
- **Speculative Generality**: trừu tượng, tham số, hook cho nhu cầu spec không có. → xoá, inline lại tới khi có nhu cầu thật.
- **Message Chains**: chuỗi `a.b().c().d()` caller không nên biết. → giấu đường đi sau một method của đối tượng đầu.
- **Middle Man**: lớp/hàm chỉ chuyển tiếp. → bỏ, gọi thẳng đích.
- **Refused Bequest**: lớp con bỏ hoặc ghi đè phần lớn thứ thừa kế. → bỏ kế thừa, dùng composition.

## Cách báo

Mỗi finding: tên smell hoặc điều khoản chuẩn, `tệp:dòng`, đoạn trích, và gắn "chuẩn repo (cứng)" hay "smell baseline (judgement)". Smell baseline không vượt Low trừ khi nó che một lỗi hành vi có bằng chứng.
