# Giao thức vòng tối ưu metric

Dùng cho script `optimize-metric.workflow.js`. Commit gate, proof và các điều cấm test nằm ở `writer-rules.md`, không nhắc lại ở đây. Tài liệu này chỉ chốt phần riêng của vòng tối ưu: vai trò, schema log, quy tắc không lặp lại, xử lý nhiễu.

Hai nguồn tham khảo (`alp-autoresearch`, `alp-loop`) lệch nhau ở hai điểm; script chốt như sau:

| Điểm | Nguồn cũ | Chốt |
|---|---|---|
| Commit | Commit **trước** khi đo, hỏng thì revert | Sửa trên working tree, chỉ commit vòng được giữ; discard = `git restore` scope |
| Guard | Sau verify, có "rework" hai lần khi đỏ | Guard chạy **trước** quyết định keep; đỏ là discard, không rework (vòng sau thử hướng khác) |
| Log | TSV 6 cột (nguồn A) hoặc khác (nguồn B) | Một schema 11 cột bên dưới |

## 1. Vai trò mỗi vòng

| Bước | Ai | Được làm | Không được |
|---|---|---|---|
| Đề xuất | `implementer` | Sửa tệp trong scope đúng **một** thay đổi nguyên tử | Commit, chạy lệnh đo hoặc guard, sửa lệnh đo, guard, test, cấu hình đo hay tệp ngoài scope |
| Đo | `explorer` | Chạy lệnh đo **một lần**, trả output thô và số | Sửa tệp, restore |
| Guard | `explorer` | Chạy guard một lần, trả output thô và exit code | Sửa tệp |
| Đo lại (chỉ vòng sắp giữ) | `verifier` (khác provider nếu có) | Chạy lại lệnh đo độc lập, không biết số của lần trước | Sửa tệp |
| Giữ | `implementer` | Stage đúng path của vòng, commit, ghi một dòng log kèm SHA | Push, amend, `git add -A` |
| Bỏ | `implementer` | `git restore --source=HEAD --staged --worktree -- <scope>`, xoá file mới của vòng bằng `rm`, ghi một dòng log | `git reset --hard`, `git clean`, stash |

Script quyết định keep/discard bằng số trong schema, không bằng lời tóm tắt. Agent đo trả **output thô** (đuôi đủ để thấy kết quả) và `value`; số phải xuất hiện trong output thô, nếu không phép đo bị coi là không hợp lệ.

Guard là bất khả xâm phạm: guard đỏ nghĩa là thay đổi sai, không phải guard sai. Guard đỏ ngay ở baseline thì chưa được chạy vòng nào (`needs_decision`, id `opt-guard`).

## 2. Quyết định

Gọi `baseline` là số hiện tại (sau mỗi vòng keep là số đo lại của vòng đó), `improvement` theo `direction` (`lower`: baseline − số mới; `higher`: số mới − baseline).

Keep khi **đủ cả bốn**:

1. Phép đo hợp lệ (`ran`, exit 0, số có trong output thô).
2. `improvement > minDelta`.
3. Guard xanh (hoặc không có guard).
4. Đo lại hợp lệ, `|đo lại − đo| ≤ max(minDelta, 1e-9)` và đo lại cũng tốt hơn baseline quá `minDelta`.

Còn lại là discard. Guard chỉ chạy khi bước 1–2 đã đạt (vòng đã chắc chắn discard thì bỏ qua guard để tiết kiệm agent, cột `guard` ghi `skipped`).

Discard cũng áp dụng khi: không có thay đổi nào trong cây, thay đổi chạm ngoài scope, lặp lại thay đổi đã thử, agent đề xuất/đo lỗi. Sau discard cây phải sạch (`git status --porcelain` rỗng, HEAD không đổi); không sạch thì dừng `needs_decision` (`opt-dirty`).

## 3. Schema log

Một file TSV, dòng đầu là tiêu đề, **một dòng mỗi vòng**, thêm vào cuối file, không sửa dòng cũ. Mặc định file nằm ở `.git/utracode-optimize/<nhánh, / thành ->.tsv` (đường dẫn thật do `git rev-parse --git-path`):

- ngoài working tree nên ghi log không làm cây bẩn và `git restore` không xoá log;
- mỗi nhánh một file, vòng sau và run sau (resume hoặc chạy mới) đọc lại được;
- nằm trong `.git` nên không bị commit nhầm. `args.logPath` tuỳ chỉnh mà nằm trong cây và không bị ignore thì preflight trả `no_run`.

| Cột | Nội dung |
|---|---|
| `round` | Số vòng trong run (bắt đầu từ 1; run mới đếm lại từ 1, các dòng cũ vẫn nằm trong file) |
| `decision` | `keep` hoặc `discard` |
| `metric` | Số đo của vòng, `-` nếu không đo được |
| `baseline` | Baseline lúc vào vòng |
| `delta` | `improvement` đã tính theo hướng (dương là tốt hơn) |
| `guard` | `pass`, `fail`, `none` (không có guard) hoặc `skipped` |
| `remeasure` | Số đo lại của vòng keep, `-` nếu không đo lại |
| `commit` | SHA 40 ký tự khi keep, `-` khi discard |
| `files` | Path đã sửa, cách nhau bằng dấu phẩy |
| `change` | Một câu mô tả thay đổi |
| `reason` | Vì sao keep/discard (số liệu, tên guard đỏ, "lặp lại vòng K", "chạm ngoài scope"...) |

Ký tự TAB và xuống dòng trong trường bị thay bằng khoảng trắng. Mọi secret trong output thô che thành `<REDACTED>`.

Đối chiếu trạng thái của nguồn cũ: `crash` (lệnh đo hỏng) và `guard-failed` là `discard` với `reason` tương ứng; `no-op` (dưới `minDelta`) là `discard` với `reason` "không tốt hơn baseline quá minDelta".

## 4. Không lặp lại

- Implementer **đọc log trước khi đề xuất** (script đưa bảng các vòng vào prompt, kèm log của run trước nếu có). Thay đổi đã thử, kể cả đã discard, không thử lại; biến thể chỉ đổi tên cũng không.
- Test tính nguyên tử: mô tả thay đổi trong một câu, câu chứa "và" thì tách thành hai vòng.
- Học từ log: khai thác kiểu thay đổi đã được giữ; discard liên tiếp trên cùng một vùng thì đổi tệp hoặc kỹ thuật.
- Script còn chặn tất định: `change` trùng (sau chuẩn hoá chữ hoa, khoảng trắng) với một vòng trước thì discard ngay, không tốn lượt đo.
- Hết ý tưởng mới hợp lý thì trả `status: "no_idea"`: run dừng với outcome `no_more_ideas`. Đừng đề xuất thay đổi rỗng để cho đủ vòng.

## 5. Nhiễu

- Preflight đo baseline **hai lần**; `noise = |lần 1 − lần 2|`. `noise > minDelta` thì không bắt đầu vòng nào, trả `needs_decision` (`opt-noisy`): đặt `args.minDelta ≥ noise`, làm lệnh đo tất định (cố định seed, cache, dữ liệu vào) hoặc dừng. Metric tất định (đếm dòng, lỗi lint, kích thước bundle) để `minDelta` 0.
- `minDelta` là ngưỡng "tốt hơn có nghĩa": cải thiện nhỏ hơn hoặc bằng ngưỡng là discard, không phải thất bại. Gợi ý theo nguồn cũ: thấp 0; trung bình 1–2% baseline; cao 3–5% baseline.
- Lệnh đo nhiễu cao nên tự lặp bên trong lệnh và in **trung vị** (một con số). Script không lặp lệnh đo thay bạn; mỗi vòng chỉ có hai lần đo (đo và đo lại).
- Đo lại là cổng chống nhiễu cho vòng keep: lệch quá `minDelta` thì discard dù lần đo đầu đẹp.
- Môi trường (seed, cache ấm hay lạnh, tiến trình nền) do người gọi giữ ổn định; script không kiểm soát được.

## 6. Dừng và nối run

| Điều kiện | Kết quả |
|---|---|
| Đủ `iterations` | `done`, outcome `complete` |
| 10 discard liên tiếp | `done`, outcome `plateau` |
| Implementer báo hết ý tưởng | `done`, outcome `no_more_ideas` |
| Token còn lại < chi phí một vòng | `done`, outcome `budget` |
| Hết `perRun` vòng mới (mặc định 5, tối đa 8) | `continue` kèm hướng dẫn: chạy lại `run_workflow` với `resumeFromRunId` và **cùng args** |
| Cây bẩn sau discard, commit lỗi, guard đỏ ở baseline, đo nhiễu, boundary | `needs_decision`, id `opt-*` |
| Preflight: cây bẩn, đang ở `main`/`master`, lệnh đo không chạy | `no_run`, không vòng nào bắt đầu |

Vòng đã có cache khi resume không tính vào `perRun`. Script nhận biết bằng `budget.spent()` không đổi, nên mỗi bước thật phải tốn token. Preflight bị cache khi resume: sau `no_run` hoặc `opt-guard`, chạy **mới** thay vì resume.
