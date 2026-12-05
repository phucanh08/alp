---
description: "Khảo sát kiến trúc repo hoặc lần theo luồng xử lý: ước lượng quy mô, chia vùng song song, trinh sát chống làm lại, trả brief 6 ô có nhãn evidence."
agent: explorer
team:
  - agent: explorer
    role: Khảo sát một vùng thư mục được giao, chỉ đọc
    when: repo đủ lớn để chia vùng (bước 2); tối đa 4 member chạy song song
---

# Khảo sát codebase

Chỉ đọc. Chi tiết thứ tự reuse, red flags và "không thấy ≠ không có" nằm ở `recon-protocol.md`; cấu trúc brief ở `research-brief-template.md` (`read_agent_reference`, `agent: explorer`). Nhãn evidence (Local/Upstream/Docs/Inference) theo prompt của `explorer`.

## Mức sâu

Lấy từ handoff; không nêu thì chọn Standard.

- **Quick**: rủi ro thấp, seam local rõ. Contract repo + reuse local.
- **Standard**: contract → reuse local → upstream → docs đúng version.
- **Deep**: cắt ngang nhiều module, nhạy version hoặc chạm boundary. Như Standard, thêm so sánh ≥2 đường và kiểm version binary thật.

## Các bước

1. **Ước lượng quy mô**: đếm tệp và LOC theo thư mục (`git ls-files`, bỏ `.git`, `node_modules`, cache, tệp sinh ra, secret). Chỉ chọn thư mục thực sự tồn tại. Từ khóa của tính năng thì Grep/Glob rộng để biết mã nằm ở đâu.
2. **Chia vùng**: một vùng rõ hoặc repo nhỏ thì lead tự khảo sát. Repo lớn thì chia vùng thư mục **không chồng nhau** (ví dụ `src/`, `tests/`, `config/`, tài liệu) và giao tối đa 4 member `explorer` qua `create_worker`, chạy song song. Brief mỗi member nêu: vùng cụ thể, câu hỏi cần trả lời, mức sâu, yêu cầu trả `tệp:dòng` kèm nhãn, và rằng nó chỉ đọc, không tạo Worker con. Member quá thời gian thì bỏ qua và ghi vùng đó vào Unresolved.
3. **Trinh sát chống làm lại** (lead, theo `recon-protocol.md`): đọc contract repo (`AGENTS.md` và bảng chỉ mục docs của nó trước, `CLAUDE.md` là fallback, README), tìm reuse **local** trước, rồi **upstream**, rồi **docs đúng version**. Quick dừng sau local. Local mâu thuẫn docs thì local thắng, ghi lại.
4. **Lần một luồng đại diện** từ đầu vào tới đầu ra: nơi dữ liệu được kiểm tra, biến đổi, lưu. Đối chiếu với test, cấu hình hoặc một call site khác; nhánh chưa xác minh thì ghi rõ.
5. **Gộp**: bỏ trùng giữa các vùng; mâu thuẫn giữa vùng thì nêu cả hai kèm `tệp:dòng`, không tự chọn. Kết quả có hai danh sách: **Relevant files** (`path - lý do`) và **Unresolved questions** (kể cả vùng chưa khảo sát).
6. Viết brief theo `research-brief-template.md`: Bottom line, Repo snapshot, Local, Upstream/Docs, Đề xuất (dùng lại local → capability có sẵn → adapt upstream → viết mới), Risk/unknown. Hai đường khác nhau đáng kể thì trình cả hai, không tự ruling.

## Kết luận và bàn giao

Handoff 6 ô; explorer chỉ đọc nên bỏ Candidate, Ownership `released`.

### Kết luận

Trả lời trực tiếp câu hỏi của Main, nêu mức sâu đã dùng và phạm vi đã khảo sát.

### Kết quả

Brief 6 ô gắn nhãn evidence: bản đồ luồng/thành phần với `tệp:dòng`, Relevant files, Unresolved questions và đề xuất đường nhẹ nhất kèm lý do và điều sẽ đảo đề xuất.

### Kiểm chứng

Lệnh đã chạy kèm output (đếm tệp, grep, lệnh xem version), phạm vi mỗi vùng đã đọc, tìm ở đâu mà không thấy, và Unknown/risk. Unknown là kết quả hợp lệ.
