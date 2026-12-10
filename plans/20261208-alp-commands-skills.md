# Commands và skills trong `.alp/`, Bot là một project

Ngày 2026-12-08. Đã chốt với anh. Nối tiếp `plans/20261208-project-library-in-alp.md`.

Trạng thái: giai đoạn 1 (`35bf42e6b`), 2 (`f44592eb1`), 3 (`45e8876a0`) và 4 đã xong. Giai đoạn 4: Library trong app chỉ hiển thị (không sửa) commands và skills; skill gắn vào agent/workflow được nạp sẵn nội dung vào system prompt.

## Đã chốt

| #   | Vấn đề             | Chốt                                                                                                                                                                                                           |
| --- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Mục tiêu           | Alp tự đọc nên chạy được trên mọi provider. Gom vào `.alp/`, commit vào git. Gắn skill vào agent và workflow UtraCode: để sau.                                                                                 |
| 2   | Command và skill   | Hai loại riêng. Command: chỉ người dùng gọi (`/tên`), agent không thấy. Skill: người dùng gọi `/tên` và agent tự dùng. Trùng tên command và skill là lỗi, `/tên` gọi command.                                  |
| 3   | Skill của provider | Chạy song song. Alp chỉ đọc `.alp/skills/`, không đọc `.claude/skills` hay `.agents/skills`. Trùng tên với command hoặc skill của provider thì bản `.alp` thắng, danh sách `/` chỉ hiện một dòng.              |
| 4   | Các lớp            | project → host → bundled, như agents và workflows. Host: `$ALP_HOME/utracode/commands/`, `skills/`. Bundled command: `/docs-*`. Bundled skill: chưa có. Skill `alp-*` vẫn cài vào thư mục của provider như cũ. |
| 5   | Ai dùng            | Theo công tắc UtraCode, như memory. Mọi agent trong project: Main, Worker, agent của workflow. Người dùng gõ được `/command` cho Worker, kể cả `/docs-*`.                                                      |
| 5b  | Bot                | `~/alp-bot` là một project, có `.alp/` riêng: skills, commands, workflows, agents. Bot không đọc `.alp/` của project khác; worker Bot tạo trong project X đọc `.alp/` của X.                                   |
| 5c  | Memory của Bot     | Gộp vào `~/alp-bot/.alp/memory/` (hướng b). Bot dùng các tool `*_project_memory`.                                                                                                                              |
| 6   | Root hay worktree  | Đọc ở root checkout của project, như memory và agents.                                                                                                                                                         |

## Định dạng

- `.alp/commands/<tên>.md`: frontmatter `description`, `argumentHint`, `argumentDefault`; thân là template có `$ARGUMENTS` (`parseCommandSource`).
- `.alp/skills/<tên>/SKILL.md` + file đi kèm: chuẩn Agent Skills (`name`, `description`, thân). Bỏ qua `allowed-tools`: checkout không tự cấp quyền.

## Cách chạy

- **Command:** `list_commands_response` thêm command `kind: "command"`. Tin nhắn người dùng đúng `/tên [args]` được daemon thay bằng template. Tin nhắn giữa các agent không bị mở rộng.
- **Skill:** prompt lúc mở agent có danh sách tên và mô tả, có giới hạn số lượng. Tool `read_project_skill(name, file?)` đọc thân hoặc file đi kèm. `/tên-skill args` hiện với `kind: "skill"`; daemon gửi "dùng skill X" + thân + yêu cầu.
- Cập nhật có hiệu lực từ lần mở hoặc resume tiếp theo, như memory.
- An toàn như lớp project: không qua symlink, giới hạn kích thước, không bypass.

## `/docs-*` với Worker

Template viết cho Main. Thêm câu: nếu không giao được Worker (tầng 3 hoặc `allowSubWorkers: false`) thì tự chạy workflow `update-documentation`.

## Memory của Bot: chi tiết mặc định (Main tự chọn, chờ anh xem)

- `- Name:` và `- Icon:` vẫn là các dòng đầu của `MEMORY.md`, nay ở `~/alp-bot/.alp/memory/MEMORY.md`. App (`bot-memory.ts`, `bot-host-memory.ts`, `use-bot-host-sync.ts`) đọc và ghi đường dẫn mới.
- Chuyển dữ liệu một lần: `MEMORY.md` → `.alp/memory/MEMORY.md`; `projects/<tên>.md` → topic `.alp/memory/project-<tên>.md`, daemon thêm header (`name`, `description`, `metadata.type: project`). File cũ giữ lại cho đến bản stable.
- Gate trên `server_info.features` vì app và daemon có thể lệch bản (`docs/protocol-compatibility.md`).
- `.alp/memory/` của Bot vẫn bị git ignore như mọi memory. Nếu sau này muốn đồng bộ Bot qua git thì quyết lại riêng.

## Giai đoạn

1. Commands: project + host, mọi agent, `/docs-*` cho Worker.
2. Skills: danh sách trong prompt, `read_project_skill`, `/skill`.
3. Bot là project: bỏ điều kiện loại trừ Bot, gộp memory, chuyển dữ liệu, sửa app.
4. Sau: Library trong app hiển thị commands và skills; tool ghi `write_project_skill`, `write_project_command`; gắn skill vào agent và workflow.
