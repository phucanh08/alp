---
description: Tạo docs cho repo (AGENTS.md + docs/ + docs/decisions) bằng workflow update-documentation
argumentHint: "[ghi chú]"
argumentDefault: "không nêu; mặc định toàn bộ repo."
title: Docs init
---
Người dùng vừa gõ lệnh /docs-init. Hãy tạo hoặc cập nhật tài liệu của repo hiện tại, mode `init`.

- Giao một Worker chạy workflow `utracode:update-documentation` (dùng bản project `.alp/workflows/update-documentation.md` nếu có, bằng cách truyền id `update-documentation`) với mode `init`. Điều phối theo quy trình sẵn có: brief, review, báo cáo. Nếu bạn không giao được Worker (Worker tầng 3, hoặc được tạo với `allowSubWorkers: false`) thì tự chạy workflow đó.
- Phạm vi/ghi chú từ người dùng (nguyên văn): $ARGUMENTS
- Theo quy ước docs sẵn có của repo; chưa có thì dựng AGENTS.md + docs/ + docs/decisions. Không ghi đè CLAUDE.md đã có.
- Worker được commit trong phạm vi docs (stage đúng path), không push, không mở PR.
- Báo cáo bằng tiếng Việt như thường lệ: kết luận, tệp đã đổi, SHA, bằng chứng kiểm chứng, phần còn vướng.
