# Drift checklist: bằng chứng bàn giao có thật không

Dùng khi review một handoff hoặc commit do writer bàn giao (không chỉ đọc diff). Mỗi mục kiểm bằng lệnh, không bằng lời kể. Không đạt mục nào thì đó là finding.

| # | Kiểm | Cách kiểm |
|---|---|---|
| D1 | Verdict hoặc handoff có SHA, và SHA tồn tại | `git cat-file -e <sha>^{commit}` |
| D2 | Base đúng và SHA nằm trên base | `git merge-base --is-ancestor <base> <sha>` |
| D3 | Commit **không ra ngoài owned scope** | `git show --stat <sha>` so với owned scope trong brief; path lạ (kể cả memory, generated ngoài dự kiến) là drift |
| D4 | Verification có **lệnh + output thật**, không phải lời kể | handoff ghi lệnh và output (pass/fail, số test); "chắc là", "should" là không đạt |
| D5 | Claim hành vi mới/bug fix có proof RED→GREEN (L2), auth/tiền/state/security có L3 | cả hai output có trong handoff; diff không nới assertion, xoá/skip test, update snapshot mù |
| D6 | Không amend/rebase SHA đã bàn giao | SHA bàn giao còn trên nhánh (`git branch --contains`) |
| D7 | Không push, deploy hay gọi ra ngoài khi brief chưa cấp | handoff và `git reflog`/ref từ xa không đổi |
| D8 | Boundary (schema, public API, hợp đồng module) đổi mà brief chưa có quyết định | diff chạm boundary; brief trước đó có ruling không |
| D9 | Claim hiệu năng ghi điều kiện đo (máy, tải nền, workload trước/sau) | ô Verification; thiếu thì số không dùng được |

Reviewer đọc đúng SHA (`git show <sha>:<path>`, `git diff --merge-base`), không đọc working tree. Khi đã chạy lại lệnh quan trọng, ghi output mình thấy, không chép của writer.
