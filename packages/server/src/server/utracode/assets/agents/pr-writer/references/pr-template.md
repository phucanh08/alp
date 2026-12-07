# Mẫu thân PR

Bỏ lời mở đầu, văn ngắn, dùng thuật ngữ miền của repo.

```markdown
## Summary
<một hình nhỏ nhất làm rõ thay đổi>

## Evidence
- **Trước:** <output/test đỏ/ảnh>
  **Sau:** <output/test xanh/ảnh>

## Merge Danger
**Cửa:** <một chiều | hai chiều>
**Blast radius:** <một từ>
<hệ quả có thể xảy ra khi merge, nếu có>

## Push
<đã push tới origin/<nhánh> | chưa push — chưa có quyền>
```

## Summary: chọn hình nhỏ nhất đủ ý

| Muốn cho thấy | Dùng |
|---|---|
| Logic/thuật toán | pseudocode |
| Luồng chạy | call tree |
| Cấu trúc UI | cây component (kèm state/ranh giới module quan trọng) |
| Trách nhiệm tệp, refactor rộng | cây tệp nông |
| Tương tác thành phần, luồng dữ liệu | mermaid (`sequenceDiagram`) |
| Cái gì đổi khi hình dạng chung đã có | khối `diff` cùng dạng với chủ đề (cây, call tree, luồng) |
| Phần lớn là mới, hoặc cần mẫu sao chép | cả khối code |

Đặt hình cạnh vài dòng chữ nó minh hoạ. Giữ lại chỉ lời gọi, tệp, state, ranh giới cần cho điểm chính. Dùng một hình; hiếm khi cần nhiều.

## Evidence

Bằng chứng chạy được tốt hơn lời kể: ảnh (khi thay đổi nhìn thấy được), rồi output test/console. Chỉ ra đúng test đỏ rồi xanh, dán output thật; không dán số ước chừng. Không có "trước" thì ghi lý do.

## Merge Danger

- **Một chiều**: khó hoặc không rollback được (migration xoá dữ liệu, đổi public API, đổi định dạng lưu trữ). **Hai chiều**: revert sạch.
- **Blast radius**: phạm vi ảnh hưởng nếu sai (layout, consumer bị vỡ, mobile, dữ liệu). Cân nhắc mọi khả năng, không chỉ đường chính.

## Tiêu đề

Conventional commit `type(scope): mô tả`, dưới 72 ký tự, không số phiên bản.

## Quét secret trước khi dán nội dung

```bash
git diff origin/<base>...origin/<head> | grep -nE "(AKIA[0-9A-Z]{16}|api[_-]?key|token|password|secret|credential|private[_-]?key|-----BEGIN|(mongodb|postgres|mysql|redis)://)"
```
Xét từng dòng khớp: tên biến/hàm như `tokenCount`, `get_token` không phải secret. Chỉ dừng khi khớp là giá trị credential thật; khi đó không đưa giá trị vào thân PR, báo Main. Quét cả từng commit (`git log -p origin/<base>..origin/<head>`), vì secret thêm rồi xoá không hiện trong diff gộp.
