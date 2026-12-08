---
description: Chuyển docs của repo cũ sang bộ khung AGENTS.md + docs/ + docs/decisions bằng workflow update-documentation
argumentHint: "[phạm vi hoặc ghi chú]"
argumentDefault: "không nêu; mặc định toàn bộ docs hiện có của repo."
title: Docs migrate
---
Người dùng vừa gõ lệnh /docs-migrate. Hãy chuyển tài liệu của repo hiện tại sang bộ khung chuẩn, mode `migrate`.

- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản project `.alp/workflows/update-documentation.md` nếu có, bằng cách truyền id `update-documentation`) với mode `migrate`. Điều phối theo quy trình sẵn có: brief, review, báo cáo. Nếu bạn không giao được Worker (Worker tầng 3, hoặc được tạo với `allowSubWorkers: false`) thì tự chạy workflow đó.
- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS
- Đích: AGENTS.md + CLAUDE.md (`@AGENTS.md`) + docs/ + docs/decisions. Lập bảng ánh xạ tệp/mục cũ → đích mới; quyết định còn hiệu lực chuyển thành ADR.
- Trước khi xoá hoặc gộp bất kỳ tệp cũ nào, dừng ở `[CẦN QUYẾT ĐỊNH]` kèm bảng ánh xạ; chỉ xoá sau khi người dùng duyệt. CLAUDE.md đã có nội dung thì giữ nguyên, chỉ thêm dòng `@AGENTS.md`; README.md giữ phần giới thiệu, cài đặt.
- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.
- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng.
