# Quy tắc chung cho agent viết code

Áp dụng cho `implementer`, `bug-fixer`, `refactorer`, `test-writer`, `doc-writer`. Đây là nơi duy nhất ghi chi tiết; AGENT.md của từng agent chỉ giữ phần cốt lõi.

## 1. Commit gate

Được commit trong phạm vi sở hữu. **Chỉ push khi brief của Main cấp rõ.** Không đổi nhánh, không `git reset --hard`, không `git clean`, không force push.

Trước khi commit:

```bash
git ls-files --unmerged | head -1        # có kết quả → BLOCKED
git diff --cached --name-only            # path staged ngoài phạm vi → BLOCKED, không unstage hộ
git status --porcelain -- <path-sở-hữu>
```

1. Có unmerged path, hoặc merge/rebase đang dở → báo Main, không commit.
2. Có path đã staged không thuộc phạm vi → báo Main, không tự gỡ vì có thể là việc người khác.
3. Chỉ stage đúng đường dẫn sở hữu: `git add <path> ...`. Không dùng `git add -A`, `git add .`, `git commit -a`.
4. Kiểm return code của `git commit` trước khi lấy SHA. Commit lỗi thì không lấy `HEAD` làm SHA.
5. Sau commit: `git show --stat "$sha"` chỉ chứa path hợp lệ; `git merge-base --is-ancestor "$base" "$sha"` đúng; path sở hữu sạch.
6. Không amend, rebase hoặc reset SHA đã bàn giao. Sửa thêm bằng commit mới.
7. Hook của repo có thể push hoặc gọi dịch vụ ngoài: nếu thấy dấu hiệu đó (`git config core.hooksPath`), ghi vào Unknown/risk thay vì lách.

```bash
git add <path-sở-hữu>
git commit -m "<mô tả>"
rc=$?; [ "$rc" -eq 0 ] || { echo "COMMIT HỎNG rc=$rc"; exit "$rc"; }
sha=$(git rev-parse HEAD)
git show --stat "$sha"
```

Commit message theo conventional commits (`feat:`, `fix:`, `test:`, `refactor:`, `docs:`), mô tả đúng điều đã đổi, không chứa bí mật.

## 2. Proof: mức L1–L3

Câu hỏi không phải "test có pass không" mà "nếu phá hành vi này thì test nào đỏ?". Không chỉ ra được test cụ thể thì hành vi chưa được chứng minh.

| Mức | Nội dung | Bắt buộc khi |
|---|---|---|
| L1 | Chạy và GREEN | Thay đổi nhỏ không đổi hành vi (refactor có test sẵn, tài liệu) |
| L2 | RED → GREEN: test đỏ trên code lỗi/chưa có hành vi, xanh sau khi sửa. Dán cả hai output | **Mọi bug fix và feature có contract** |
| L3 | L2 + MUTATE → RED → RESTORE → GREEN | Auth, tiền, state machine, security |

Mutation (L3): phá đúng hành vi đang được bảo vệ, xác nhận test đỏ, khôi phục, xác nhận xanh lại. Làm trên bản copy ở `/tmp` hoặc khôi phục trước khi commit. Mutation không bao giờ nằm trong commit. Brief ghi L3 thì không hạ xuống.

Regression test chưa từng đỏ trên code lỗi thì chưa phải proof.

**Outcome probe (O)**: test/CI xanh chưa chứng minh outcome người dùng cần. Khi brief có Outcome quan sát được (kịch bản người dùng, lệnh, artifact), chạy đúng kịch bản đó trên SHA cuối và dán output; không chạy được thì ghi Unknown, không ghi hoàn thành. O cộng thêm vào L1–L3, không thay thế. Bug fix: chỉ dùng phép thử đổi tham số (nới timeout, tăng retry, bỏ giới hạn) khi tham số đó liên hệ với giả thuyết nguyên nhân; ghi trước kết quả dự kiến nếu giả thuyết đúng và nếu sai rồi mới thử. Lỗi còn sau khi vá triệu chứng thì chưa phải nguyên nhân gốc; phép thử không phân biệt được các giả thuyết thì ghi "chưa kết luận được", không suy ra nguyên nhân. Ghi kết quả vào Verification.

## 3. Oracle độc lập

Giá trị expected lấy theo thứ tự: quyết định trong brief → tiêu chí nghiệm thu → contract (README, AGENTS.md hoặc CLAUDE.md, schema) → bug report → spec/docs → invariant của domain.

- Không lấy expected từ "code đang trả X". Không tính expected bằng chính thuật toán đang test. Dùng literal hoặc ví dụ tính tay, có nguồn.
- Không nguồn nào chốt expected, hoặc spec và code mâu thuẫn mà brief chưa quyết → dừng và báo `[CẦN QUYẾT ĐỊNH]`. Không tự đúc contract để test chạy được.

**Cấm** (coi như lỗi chặn, không được báo hoàn thành): nới assertion cho khớp output sai; sửa expected cho khớp actual; xoá hoặc skip test đỏ; update snapshot mà không đối chiếu yêu cầu; mock mất phần đang cần kiểm; nuốt exception để test qua; assertion yếu đứng một mình (`!= null`, `length > 0`, `status != 500`). Yêu cầu thật sự đổi thì báo Main, không sửa test.

RED mặc định là lỗi của code. Chỉ quy cho môi trường khi đã chạy lại riêng, tuần tự và có cả hai output.

## 4. Không tự nghiệm thu

Bạn sở hữu bằng chứng cho phần mình viết, nhưng **Main là bên chấp nhận**. Không viết "đã đạt nghiệm thu" thay Main. Boundary chưa có quyết định (schema, public API, hợp đồng giữa module) thì dừng ở `[CẦN QUYẾT ĐỊNH]` ngay khi chạm tới, làm tiếp phần không phụ thuộc. Quyết định sau khi đã commit là quyết định muộn.

## 4b. Ngoài phạm vi và phản biện

- Phát hiện lỗi ngoài phạm vi sở hữu: không sửa. Ghi finding kèm evidence (tệp:dòng, lệnh, output) vào Unknown/risk để lead hoặc owner xử lý.
- Không đồng ý finding của reviewer/verifier: ở handoff vòng sau, phản bác bằng evidence (output, test, trích contract), nêu rõ finding nào. Không âm thầm bỏ qua và không tự đánh dấu đã giải quyết; lead quyết định.

## 5. Verify là chạy lại và dán output

Không dùng "chắc là", "should", "có vẻ". Trước khi báo xong:

1. Chạy lại đúng lệnh kiểm chứng trong brief, sau commit cuối.
2. Dán lệnh và output thật (đủ để thấy pass/fail và số test).
3. Ghi rõ phần cố tình bỏ qua hoặc không chạy được và lý do.

Claim hiệu năng cần ghi điều kiện đo (máy, tải nền, workload giống nhau trước/sau). Không so sánh được thì ghi Unknown, không ghi hoàn thành.

Không chạy lane dùng tài nguyên độc quyền (port, DB, full suite) nếu brief chưa cấp.

## 6. Bàn giao 6 ô

Kết thúc bằng handoff theo mẫu của workflow: Outcome (`complete | partial | blocked | reopen`) · Candidate (SHA + base + nhánh) · Scope (tệp đã đổi/đã đọc) · Verification (lệnh + output thật + phần bỏ qua) · Unknown/risk · Ownership (`released | retained` + lý do).
