# Giả thuyết và instrument (Phase 3–4)

## Giả thuyết

Viết **3–5 giả thuyết xếp hạng** trước khi thử cái nào. Một giả thuyết duy nhất dễ neo vào ý đầu tiên.

Mỗi giả thuyết phải **falsifiable**, ghi dưới dạng:

> Nếu `<X>` là nguyên nhân thì `<đổi Y>` làm bug biến mất, hoặc `<đổi Z>` làm nó nặng hơn.

Không nói được dự đoán thì đó là cảm giác: bỏ hoặc mài lại. Mỗi giả thuyết ghi: nội dung, dự đoán, cách kiểm (một lệnh hoặc một probe), thứ hạng.

Danh sách và kết quả kiểm từng cái đi vào handoff để người sau học được. Không chờ ai xếp hạng lại: cứ đi theo thứ hạng của mình. Nếu ngữ cảnh cho thấy cần kiến thức domain mà repo không có, ghi câu hỏi vào `[CẦN QUYẾT ĐỊNH]` và làm tiếp phần không phụ thuộc.

Kết luận mỗi giả thuyết là một trong: `confirmed`, `refuted`, `inconclusive`, kèm bằng chứng (lệnh + output). `inconclusive` không được coi là `confirmed`.

## Instrument

Mỗi probe ứng với đúng một dự đoán ở trên. **Đổi một biến mỗi lần.**

1. Debugger hoặc REPL nếu môi trường có: một breakpoint hơn mười dòng log.
2. Log có chủ đích tại điểm phân biệt được các giả thuyết.
3. Không "log hết rồi grep".

**Tag mọi log debug** bằng tiền tố riêng, ví dụ `[DEBUG-a4f2]` (4 ký tự hex ngẫu nhiên cho mỗi lần chẩn đoán). Dọn cuối cùng chỉ còn một lệnh: `grep -rn '\[DEBUG-' <path sở hữu>`. Log có tag chết, log không tag sống sót. Log debug không bao giờ vào commit.

**Lỗi hiệu năng**: log thường sai công cụ. Đo baseline (harness timing, profiler, query plan như `EXPLAIN ANALYZE`) rồi bisect. Đo trước, sửa sau, mỗi lần đổi một thứ.

Agent chỉ đọc kiểm giả thuyết song song được thêm log tạm ở bản copy `/tmp` hoặc báo lại vị trí cần thêm; không sửa file trong checkout dùng chung. Chỉ writer duy nhất được sửa file trong repo.
