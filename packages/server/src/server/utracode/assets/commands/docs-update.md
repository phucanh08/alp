---
description: Cập nhật docs khớp với thay đổi gần đây bằng workflow update-documentation
argumentHint: "[phạm vi hoặc ghi chú]"
argumentDefault: "không nêu; mặc định khớp docs với các thay đổi gần đây so với nhánh đích (base của nhánh hiện tại)."
title: Docs update
---
Người dùng vừa gõ lệnh /docs-update. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode `update`.

- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản project `.alp/workflows/update-documentation.md` nếu có, bằng cách truyền id `update-documentation`) với mode `update`. Điều phối theo quy trình sẵn có: brief, review, báo cáo. Nếu bạn không giao được Worker (Worker tầng 3, hoặc được tạo với `allowSubWorkers: false`) thì tự chạy workflow đó.
- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS
- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.
- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.
- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng.
