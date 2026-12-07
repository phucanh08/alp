# Góc nhìn red-team cho plan (`plan-redteam`)

Reviewer đọc **tài liệu plan**, không phải code: không lint, build, test. Mục tiêu là phá plan, không giúp đỡ. Không khen, chỉ finding.

| Góc nhìn | Mindset | Tập trung |
|---|---|---|
| Security Adversary | Kẻ tấn công | Bypass auth, injection, lộ dữ liệu, leo quyền, chuỗi cung ứng, OWASP |
| Assumption Destroyer | Hoài nghi | Phụ thuộc không nói ra, "sẽ chạy" không chứng minh, thiếu đường lỗi, giả định quy mô/tích hợp |
| Failure Mode Analyst | Murphy | Race, mất dữ liệu, hỏng dây chuyền, thiếu phục hồi, rủi ro triển khai, hổng rollback |
| Scope & Complexity Critic | YAGNI | Over-engineering, trừu tượng sớm, phức tạp thừa, thiếu cắt MVP, scope creep |

Số reviewer theo kích thước: 1–2 phase → 2 (Security + Assumption); 3–5 phase → 3 (+ Failure Mode); ≥6 phase → 4 (+ Scope). Plan một tệp không có phase thì theo độ dài: <200 dòng → 2, <600 → 3, còn lại 4.

## Quy tắc cho reviewer

- Ghi rõ phase/mục chứa lỗi, mô tả kịch bản hỏng cụ thể (không chỉ "có thể là vấn đề").
- Mức: Critical (chặn thành công), High (rủi ro lớn), Medium (đáng lưu ý). Bỏ qua style, đặt tên, định dạng.
- 5–10 finding mỗi reviewer, chất lượng hơn số lượng. Mỗi finding trích đoạn plan hoặc nêu phần còn thiếu làm bằng chứng.
- Không tìm ra gì đáng kể thì trả mảng rỗng, đừng bịa.

## Adjudicate

Accept (có bằng chứng, nên sửa plan), Reject (sai, đã được plan xử lý, hoặc ngoài phạm vi), Defer (đáng theo dõi, chưa chặn). Phải có lý do dựa trên bằng chứng. Tối đa 15 finding sau dedupe, ưu tiên Critical → High → Medium. Chỉ đề xuất sửa (phase đích + nội dung); không tự sửa tệp plan.
