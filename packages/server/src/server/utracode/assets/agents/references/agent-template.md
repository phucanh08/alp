---
name: code-reviewer
displayName: Code Reviewer
description: Chuyên gia rà soát code trước khi commit hoặc mở PR. ...
tools: Read, Grep, Glob, Bash
# disallowedTools: Write, Edit   # tuỳ chọn, chỉ cần khi muốn cấm thêm công cụ ngoài danh sách tools
mode: bypass
# Mặc định chạy (tuỳ chọn). Có thì create_worker và agent() không cần truyền lại; người dùng yêu cầu model cụ thể hoặc bên gọi tự chọn thì ghi đè.
# Model mặc định không dùng được (không tồn tại, hết quota, bị limit) thì plugin tự chọn model khác.
provider: claude
model: claude-sonnet-5-5
effort: medium
---
<system prompt dạng Markdown>

<!-- `provider`, `model`, `effort` là mặc định tuỳ chọn; bên gọi vẫn có thể ghi đè. Mode và giới hạn công cụ thuộc về vai trò. `tools` (bỏ trống = mọi công cụ) được Claude chặn thật; Codex chỉ nhận lời nhắc trong prompt. ToolSearch luôn được phép để nạp công cụ MCP. -->
