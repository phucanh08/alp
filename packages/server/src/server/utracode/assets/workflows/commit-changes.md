---
description: "Gom thay đổi trong phạm vi sở hữu thành các commit theo ý định, quét secret, trả candidate base..head."
agent: implementer
---

# Commit thay đổi

Quy tắc commit gate (kiểm unmerged/staged, chỉ stage đúng path, kiểm return code, không amend SHA đã bàn giao, hook) nằm ở `writer-rules.md` mục 1 (`read_agent_reference`, `agent: implementer`); không lặp lại ở đây. Workflow này chỉ đóng gói việc đã làm, không sửa code cho commit dễ hơn.

## Các bước

1. **Kiểm cổng** theo `writer-rules.md` mục 1. Có path **đã staged** ngoài owned scope thì `BLOCKED` kèm `git status --porcelain`; không `stash`, `reset`, `clean`, `checkout --` hộ. Thay đổi chưa staged ngoài scope thì không đụng, không stage, chỉ ghi vào "Ngoài scope" của kết quả. Working tree trong scope đã sạch thì không tạo commit rỗng, nhưng vẫn chạy bước 7 (quét dải) trước khi báo xong.
2. Ghi `base`: base của handoff, hoặc merge-base với nhánh đích khi gọi từ `ship-pr` (phải là tổ tiên của HEAD). Chỉ khi handoff không có base mới dùng `git rev-parse HEAD`; khi đó bước 7 chỉ phủ commit mới tạo. Đọc diff đủ để hiểu ý định: staged, unstaged, untracked, xoá, đổi tên.
3. **Chia nhóm theo ý định**, không theo loại tệp: nền tảng/config trước phần phụ thuộc; mã nguồn và test chứng minh cùng hành vi đi chung; docs tách khi tự có nghĩa; tệp generated chỉ khi là deliverable. Một nhóm không kéo path ngoài scope. Không gộp cả cây thành một `chore`.
4. **Quét secret trên nội dung đã stage** (bao cả tệp mới chưa theo dõi), ngay trước **mỗi** commit, không quét `git diff` chưa stage:
   ```bash
   git add <path-nhóm>
   git diff --cached | grep -nE "(AKIA[0-9A-Z]{16}|api[_-]?key|token|password|secret|credential|private[_-]?key|-----BEGIN|(mongodb|postgres|mysql|redis)://)"
   git diff --cached --name-only | grep -E "\.(env|pem|key|p12)$|credentials\.json|secrets\.json"
   ```
   Có khớp thật (không phải tên biến như `tokenCount`) thì `BLOCKED`: `git restore --staged <path-nhóm>` (chỉ path vừa stage), không đưa giá trị vào commit hay báo cáo. Scanner lỗi cũng là `BLOCKED`.
5. **Quality gate một lần** trước commit đầu bằng lệnh fast/unit trong brief hoặc `AGENTS.md` và bảng chỉ mục docs của nó (`CLAUDE.md` là fallback). Không có lệnh hoặc không chạy được thì ghi `skipped` kèm lý do. Không chạy lane độc quyền (port, DB, full suite) nếu brief chưa cấp.
6. **Commit từng nhóm**: (đã stage và quét ở bước 4) `git commit -m "type(scope): chủ đề" -m "vì sao nhóm này đi cùng"` → kiểm `rc` → `git show --stat HEAD` chỉ chứa path hợp lệ. Lặp cho nhóm tiếp.
7. **Quét dải commit** (bắt buộc cả khi cây đã sạch và không có commit mới, vì commit trước đó chưa chắc được quét): `git log -p "$base"..HEAD | grep -nE "<mẫu ở bước 4>"` và quét từng commit, không chỉ diff gộp (secret thêm rồi xoá vẫn nằm trong lịch sử). Khớp thật thì `BLOCKED`, không push.
8. **Chốt candidate**: `git merge-base --is-ancestor "$base" HEAD`, `git log --oneline "$base"..HEAD`, `git diff --stat "$base" HEAD`.
9. **Push chỉ khi brief của Main cấp rõ.** Remote không phải quyền push. Không có quyền thì ghi "chưa push — chưa có quyền". Không force push.

## Kết luận và bàn giao

### Kết luận

Outcome: `complete` | `blocked` kèm lý do.

### Kết quả

```text
Candidate  <head sha> (base <base sha>, nhánh <tên>)
Commits    <sha> type(scope): chủ đề (mỗi commit một dòng)
Scope      <path đã đổi>
Push       chưa push — chưa có quyền | đã push tới <remote>/<nhánh>
Ngoài scope <path chưa commit và vì sao, hoặc không có>
```

### Kiểm chứng

Lệnh quét secret và quality gate kèm output thật (hoặc `skipped` + lý do); output `git show --stat` và `merge-base --is-ancestor`. Người chấm dùng `git diff base head`, không dùng danh sách message. Thêm Unknown/risk và Ownership theo handoff 6 ô.
