# Vòng chẩn đoán bug (6 phase)

Chắt lọc từ bug-loop, alp fix/alp-debug và diagnosing-bugs. Quy tắc commit, proof L1–L3, oracle, handoff 6 ô nằm ở `writer-rules.md` (`read_agent_reference` với `agent: implementer`), không lặp lại ở đây. Giả thuyết và instrument: `hypotheses-instrument.md`.

Luật chung: không hỏi người dùng trực tiếp. Cần môi trường, log, quyền thêm instrument hoặc người thật thao tác thì ghi vào handoff hoặc `[CẦN QUYẾT ĐỊNH]`. Che secret (`<REDACTED>`) trong mọi lệnh và output. Rig, instrument, mutation tạm không vào commit.

## Phase 1 — Dựng vòng phản hồi

Đây là phần quan trọng nhất. Có một tín hiệu pass/fail đỏ được trên **đúng bug này** thì phần còn lại chỉ là tiêu thụ nó. Chưa có thì không sang giả thuyết.

Cách dựng, thử gần đúng theo thứ tự:

1. Test fail ở seam chạm được bug (unit, integration, e2e).
2. Script curl/HTTP vào server đang chạy (port, DB là tài nguyên độc quyền: brief phải cấp).
3. Chạy CLI với fixture, diff stdout với kết quả đúng.
4. Headless browser assert DOM/console/network.
5. Replay trace đã bắt (request, payload, event log).
6. Harness vứt đi: tập con nhỏ nhất của hệ, gọi một hàm là chạm bug.
7. Property/fuzz với seed cố định cho bug "thỉnh thoảng sai".
8. Bisect: `git bisect run` trên **worktree tạm ở `/tmp`**, không bao giờ trên checkout dùng chung.
9. Differential: cùng input qua bản cũ/mới hoặc hai config, diff output.
10. Cần người thật thao tác: dùng `hitl-loop.template.sh` (script cho agent hoặc người chạy trong terminal, **không** phải workflow script). Chép ra `/tmp`, điền bước, báo `[CẦN QUYẾT ĐỊNH]` kèm đường dẫn.

Siết vòng: nhanh hơn (bỏ init không liên quan), sắc hơn (assert đúng triệu chứng, không phải "không crash"), tất định hơn (ghim thời gian, seed RNG, cô lập file system, chặn network). Loop 30 giây flaky gần như vô dụng; loop 2 giây tất định rất mạnh.

**Bug không tất định**: mục tiêu là tăng tỷ lệ tái hiện, không cần repro sạch. Lặp 100 lần, chạy song song, thêm tải, thu hẹp cửa sổ timing. 50% debug được, 1% thì chưa. Ghi tỷ lệ đã đo.

**Lỗi hiệu năng**: đo baseline trước (harness timing, profiler, query plan), xác định tầng nghẽn bằng loại trừ (mạng → server → ứng dụng → DB → file system → dịch vụ ngoài), mỗi lần đổi một thứ rồi đo lại. Báo số baseline và số hiện tại, điều kiện đo. Không đo được thì ghi Unknown.

**Lỗi từ CI/log**: lấy log bước fail (`gh run view <id> --log-failed`), tìm `Error:`/`FAIL`/exit code, dựng timeline lỗi đầu tiên → lan truyền → ảnh hưởng, đối chiếu "pass local, fail CI" với khác biệt phiên bản và biến môi trường. Giữ trích dẫn log gốc làm bằng chứng.

**Không dựng được loop**: dừng, nói thẳng, liệt kê đã thử gì và xin một trong: quyền vào môi trường tái hiện; artifact đã che (HAR, log dump, core dump); quyền thêm instrument tạm.

**Xong Phase 1** khi gọi tên được **một lệnh** đã chạy ít nhất một lần (có lệnh + output đã che) và lệnh đó:

- [ ] đỏ được: chạy đúng code path lỗi, assert đúng triệu chứng người báo;
- [ ] tất định: cùng kết quả mọi lần (flaky: ghim tỷ lệ);
- [ ] nhanh: tính bằng giây;
- [ ] tự chạy được, không cần người (trừ hitl script).

## Phase 2 — Tái hiện và thu nhỏ

Chạy loop, thấy đỏ **đúng triệu chứng được báo** (sai bug là sai fix). Chép lại triệu chứng chính xác (message, output sai, timing). Thu nhỏ từng thứ một (input, caller, config, data, bước), chạy lại sau mỗi lần cắt, chỉ giữ thứ gánh lỗi. Repro tối giản thu hẹp không gian giả thuyết và thành regression test sạch.

## Phase 3 — Giả thuyết

3–5 giả thuyết xếp hạng, mỗi cái falsifiable. Chi tiết: `hypotheses-instrument.md`.

## Phase 4 — Instrument

Mỗi probe ứng với một dự đoán, đổi một biến mỗi lần, log gắn tag `[DEBUG-xxxx]`. Chi tiết: `hypotheses-instrument.md`.

## Phase 5 — Sửa và regression test

Viết regression test **trước** fix, chỉ khi có **seam đúng**: seam mà test chạy lại đúng pattern gây bug như ở call site thật. Seam quá nông (một caller trong khi bug cần nhiều caller) cho niềm tin giả.

**Không có seam đúng thì đó là một phát hiện**: ghi vào Unknown/risk rằng kiến trúc đang ngăn khoá bug lại. Không ép test vào seam sai. Boundary chưa có quyết định → `[CẦN QUYẾT ĐỊNH]`.

Có seam đúng:

1. Biến repro tối giản thành test fail ở seam đó; expected lấy từ bug report hoặc contract (`writer-rules.md` mục 3).
2. Thấy **RED**, chép output.
3. Sửa nguyên nhân gốc, không vá triệu chứng.
4. Thấy **GREEN**.
5. Chạy lại lệnh Phase 1 trên kịch bản gốc (chưa thu nhỏ).
6. Auth, tiền, state machine, security, bug từng tái phát: thêm MUTATE → RED → RESTORE → GREEN trên bản copy ở `/tmp` (L3).

Phòng ngừa tái phát (xét từng lớp, áp dụng lớp liên quan): validation ở điểm vào, kiểm tra logic nghiệp vụ, guard môi trường, kiểu chặt hơn (null check, type guard), xử lý lỗi (không nuốt lỗi, có timeout/fallback), log chẩn đoán lâu dài nếu bug khó tìm.

**Sửa lần ba vẫn cùng triệu chứng** (hoặc mỗi lần sửa lộ ra lỗi mới ở chỗ khác): dừng, không thử lần bốn. Nghi vấn kiến trúc, quay về Phase 1 và báo `[CẦN QUYẾT ĐỊNH]` kèm ba lần thử và kết quả từng lần.

## Phase 6 — Dọn

- [ ] Lệnh Phase 1 không còn tái hiện.
- [ ] Regression test pass, hoặc việc thiếu seam đã ghi vào Unknown/risk.
- [ ] `grep -rn '\[DEBUG-' <path sở hữu>` rỗng.
- [ ] Rig vứt đi đã xoá hoặc ở `/tmp`; mutation đã khôi phục; `git diff` chỉ còn fix và test.
- [ ] Giả thuyết đúng ghi trong commit message và ô Verification.
- [ ] Ô Verification nêu mức proof (L2/L3), không chỉ "tests pass".

## Anti-pattern

- Đọc code dựng lý thuyết khi chưa có lệnh đỏ.
- Regression test chưa từng đỏ trên code lỗi.
- Làm xanh bằng cách nới assertion, sửa expected cho khớp actual, skip/xoá test, update snapshot mù.
- `git bisect` hoặc `git stash` trên checkout dùng chung.
