# UtraCode agents và workflows trong `.alp/` cấp project

Ngày 2026-12-08. Đã chốt với anh.

## Quyết định

| Câu hỏi           | Chốt                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vị trí            | `<project root>/.alp/agents/<id>/AGENT.md`, `agents/<id>/references/`, `.alp/workflows/<id>.md`, `.alp/workflows/<id>.workflow.js`. Root như memory: worktree trỏ về `project.rootPath`. |
| Git               | Commit. Chỉ `.alp/memory/` bị ignore (nó có `.gitignore` riêng).                                                                                                                         |
| Ghi               | Qua daemon: tool `write_project_workflow`, `write_project_agent`. Agent ở worktree không tự ghi vào root.                                                                                |
| `.utracode/` cũ   | Vẫn đọc dự phòng sau `.alp/`, gắn `COMPAT(utracode-repo-dir)`. Bỏ khi ra bản stable.                                                                                                     |
| Library trong app | Chỉ đọc lớp project. Nhãn "Repo" → "Project". Không đổi protocol (`source: "repo"` giữ nguyên trên wire).                                                                                |
| `mode: bypass`    | Vẫn cấm ở lớp project, cả lúc đọc lẫn lúc ghi qua tool.                                                                                                                                  |

## Thứ tự lớp

project (`<root>/.alp`, rồi `<cwd>/.utracode`) → host (`$ALP_HOME/utracode`) → bundled. `utracode:<id>` bỏ qua lớp project.

## Root của project

`createUtracodeLibrary` nhận `resolveProjectRoot(cwd)`. Bootstrap tìm workspace chứa `cwd` (`resolveWorkspaceIdForPath`) rồi lấy `rootPath` của project. Không có workspace thì dùng chính `cwd`.

## Workflow gắn vào Worker

Workflow ở lớp project được nhúng nội dung vào handoff (như host/bundled), vì Worker ở worktree có thể không có đúng bản ở root.

## Phạm vi sửa

- `utracode/library.ts`, `library-admin.ts`, `workflow/source.ts`, `workflow/service.ts`, `tools.ts`, `bootstrap.ts`.
- Tool mới: `tool-metadata.ts` (group `orchestration`, `workspace.write`), `names.ts`.
- Asset: `workflow-maker/AGENT.md`, `commands/docs-*.md`, rồi `npm run sync:utracode`.
- App: chuỗi i18n của Library.
- Docs: `docs/utracode.md` (Layers), `docs/project-memory.md` (link).
- Test: `library.test.ts`, `library-admin.test.ts`.
