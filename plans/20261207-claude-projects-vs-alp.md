# Claude Code Projects và Alp: báo cáo so sánh

Ngày 2026-12-07. Nguồn gồm tài liệu chính thức của Claude, hai bài hướng dẫn bên ngoài, những gì em tự xem trên project mẫu bằng Alp browser, và rà soát code trong `packages/app`, `packages/server`, `docs/`.

## 1. Claude Code Projects là gì

Một Project là **một cuộc hội thoại dài hạn có điều phối viên (coordinator)**. Bạn giao việc vào đó. Coordinator tự quyết việc nào trả lời ngay, việc nào tách ra thành một **thread**. Mỗi thread là một phiên riêng, có context window riêng, chạy song song rồi báo kết quả về.

- **Chạy ở đâu:** mặc định mỗi thread là một cloud session trên VM của Anthropic, nên vẫn chạy khi gập laptop. Cũng có thể chạy thread trên máy mình qua Remote Control. Khi đó thread chỉ chạy lúc máy thức.
- **Dùng trên đâu:** claude.ai/code, tab Code của desktop app, mobile app. **Không có** trên CLI, VS Code, JetBrains, Bedrock, Vertex, Foundry.
- **Gói:** public beta cho Pro, Max, Ultra (mở dần, có waitlist), Team và Enterprise (Owner phải bật 3 setting). Không có với HIPAA, ZDR, CMEK.
- **Giới hạn chính:**
  - Mỗi project thuộc về một người, không chia sẻ được.
  - Thread không chuyển được sang project khác, không gộp được hai project.
  - Repo phải ở github.com.
  - Session mở trên máy mình không thêm vào project được.

## 2. Danh mục tính năng của Claude

### 2.1 Tạo project

- **Hộp thoại tạo mới:**
  - **Name**.
  - **"Bạn muốn làm gì?"**: một mục tiêu, tối đa 8.000 ký tự.
  - **Context**: GitHub repo, file, folder, Google Drive.
  - Toggle **Project coordinator**. Tắt toggle này thì thành project kiểu cũ.
- Sau khi tạo, coordinator tự chạy một lượt. Nó có thể mở một thread thăm dò và đề xuất **Setup recommendations** (repo, scheduled task).
- Một cloud session có sẵn có thể đưa vào project bằng **Continue in project** hoặc **Move to project**.
- Không cần repo vẫn tạo được project. Khi đó thread nghiên cứu, viết tài liệu, chạy code trong sandbox và nộp file vào tab Context.

### 2.2 Coordinator

- **Điều phối:** câu hỏi nhanh thì trả lời ngay. Việc mới thì mở thread mới hoặc giao cho thread đang làm mảng đó, và nói rõ đã giao cho thread nào. Một tin nhắn chứa nhiều việc thì tách thành nhiều thread.
- **Suggested threads:** coordinator đề xuất danh sách thread. Bạn bấm từng cái hoặc bấm "chạy tất cả".
- **Báo cáo trạng thái:** em quan sát thấy coordinator gom theo Needs you / Running / Finished lately / Waiting on others, kèm link artifact và PR. Bạn có thể bảo nó "chỉ báo khi xong hoặc bị chặn".
- **Chỉnh cách làm bằng lời:** ví dụ "tối đa 2 thread cùng lúc" hay "đề xuất rồi chờ tôi duyệt". Coordinator lưu các ý này vào project memory. Đây là chỉ dẫn, không phải giới hạn cứng.
- **Ngữ cảnh:** coordinator chỉ thấy những gì thread báo về, không thấy từng bước. Nó tự compact và làm việc dựa trên tin gần đây, các thread gần đây và memory.
- **Gợi ý câu nhắn:** có các chip "Thử gửi" ngay trong chat.
- **Model riêng:** chọn model cho coordinator trong Project settings.

### 2.3 Thread

- **Mỗi cloud thread có:**
  - Branch và sandbox riêng.
  - Clone các repo của project, kèm CLAUDE.md và `.claude/rules`, skills, agents.
  - Instructions và memory của project.
  - Connectors trên claude.ai.
- **Không áp dụng trong cloud thread:** `.mcp.json`, cùng hooks, permission rules và env trong `.claude/settings.json`.
- **6 trạng thái:**
  - **Ready for review**: PR đang chờ review.
  - **Waiting on you**: cần bạn trả lời hoặc duyệt, hoặc đã lỗi.
  - **Working**: đang chạy.
  - **Landing**: PR đang trong merge queue hoặc đã bật auto-merge.
  - **Idle**: đã xong và không chờ gì.
  - **Resolved**: đã đóng. Bạn tự đóng, Claude tự đóng khi PR merge, hoặc tự đóng sau 1 tuần không hoạt động. Mở lại được.
- **Thao tác:** mở thread để đọc, nhắn thẳng vào thread, trả lời permission ngay trong thread, bấm Stop.
  - Bảo coordinator "cứ làm đi" **không** mở khóa được permission của thread.
- **Menu ⋯:** Previous/Next thread, mở cửa sổ mới, Share, Pin, Send feedback, Resolve, Delete.
- **Thông báo:** khi coordinator nhắn, khi thread lỗi, khi thread cần input. Tùy chọn báo khi thread xong một lượt. Không thông báo khi bạn đang xem project.
- **PR tự lo:** thread tự mở PR khi có thay đổi cụ thể và bật **auto-fix**. Khi CI fail nó push sửa, khi có review comment nó trả lời và sửa. Merge conflict thì bạn phải bảo nó rebase, vì GitHub không gửi webhook cho trường hợp này.

### 2.4 Overview pane (cột phải)

- **Tab Threads:** gom theo 6 trạng thái, có số đếm, chấm chưa đọc, thời gian, tìm kiếm và tùy chọn hiển thị (em quan sát). Bấm thread để mở ngay trong pane.
- **Tab Context:**
  - **Instructions.**
  - **Memory:** MEMORY.md và các file chủ đề.
  - **Files:** file đã upload và file do thread tạo ra.
  - **Artifacts.**
- **Nút "+":** thêm tab **Scheduled tasks** hoặc **Custom view** (ghim một artifact làm dashboard, em quan sát). Custom view chưa có trong tài liệu chính thức.
- **Bố cục:** pane phóng to, di chuyển và ẩn được. Khi pane đóng, nút mở pane hiện chấm báo có thread đang chờ.

### 2.5 Context, instructions, memory

- **Upload file:**
  - Tối đa 1.000 file và 2 GB mỗi lần, mỗi file tối đa 480 MB.
  - Tối đa 10 folder.
  - Thread đọc file ở `/mnt/project-files`.
  - Upload tạo bản sao. Muốn cập nhật thì upload lại và chọn Replace.
- **Project instructions:**
  - Tối đa 16.000 ký tự.
  - Gửi cho coordinator và mọi thread mới.
  - Sửa instructions chỉ ảnh hưởng thread mới.
- **Project memory (auto memory):**
  - Claude tự ghi các file yêu cầu, quyết định, cạm bẫy.
  - Mọi thread đọc `MEMORY.md` khi bắt đầu và mở file khác khi cần.
  - Bạn xem và xóa file trong Settings, riêng `MEMORY.md` thì không xóa được.
  - Muốn lưu một chỉnh sửa thì bảo "nhớ điều này".
- **Phân vai:** quy tắc của repo nằm trong CLAUDE.md, ghi chú của project nằm trong memory. Memory này tách biệt với auto memory local ở `~/.claude/projects/*/memory`.

### 2.6 Scheduled tasks trong project

- Bảo coordinator đặt lịch thì nó tạo một cloud scheduled task.
- Mỗi lần chạy thành **một thread trong project**. Task hiện ở tab Scheduled tasks.
- Trigger: cron, preset, chạy một lần, API `/fire`, sự kiện GitHub.
- Archive project hoặc admin tắt coordinator thì task dừng.

### 2.7 Quản trị và chi phí

- **Project settings:**
  - **General:** tên, icon, goal, model coordinator, "Continue threads automatically when usage limits reset".
  - **Memory:** instructions và auto memory.
  - **Environment:** repo, cloud env.
  - **Usage:** token theo từng thread.
  - **Advanced:** Pause/Resume.
- **Archive:** archive cả thread và dừng scheduled task. **Delete** xóa vĩnh viễn, nhưng PR trên GitHub vẫn giữ.
- **Chi phí:** không tính phí riêng, dùng chung quota của gói. Project nhàn rỗi không tốn gì. Chạm limit thì thread chờ reset rồi tự chạy tiếp.
- **Quyền:** thread chạy auto mode khi có. Một classifier chặn hành động rủi ro. Cloud không có bypass permissions.

## 3. So sánh với Alp hiện tại

Ký hiệu: ✅ có tương đương · 🟡 có một phần hoặc khác dạng · ❌ chưa có.

| #   | Tính năng Claude Projects                             | Alp | Alp hiện có gì                                                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Project là đơn vị chứa việc                           | 🟡  | Project là **thư mục gốc trên một host** (`projects.json`), gom theo host qua `projectKey`. Có Workspace và worktree. Project không có trang tổng quan, chỉ có trang settings.                                                                                              |
| 2   | Tạo project: tên, icon                                | ✅  | "Add project" có 3 tab Existing / Clone / New folder. "Edit project" đổi tên và icon. Có Project suggestions.                                                                                                                                                               |
| 3   | Goal "Bạn muốn làm gì?"                               | ❌  | Project không có trường mô tả hay mục tiêu.                                                                                                                                                                                                                                 |
| 4   | Context lúc tạo (repo, file, Drive)                   | 🟡  | Một project gắn một thư mục, không gắn nhiều repo hay file ngoài. Không tích hợp Google Drive.                                                                                                                                                                              |
| 5   | Coordinator điều phối, tách việc thành thread         | 🟡  | Có 3 cơ chế: (a) agent gọi `create_agent` để tạo subagent; (b) UtraCode Main → Worker và `run_workflow`; (c) Bot toàn cục giao việc cho worker trên mọi host. Chưa có **một coordinator riêng cho từng project** có memory và điều phối thông minh.                         |
| 6   | Bảng trạng thái các thread                            | 🟡  | Có **Subagents track** trong pane của agent cha (working / failed / need input / ready to review), danh sách **"Working"** của Bot, bảng **Workflow runs** của UtraCode trong Settings. Chưa có một bảng gom theo project.                                                  |
| 7   | Gom theo trạng thái và "cần bạn"                      | ✅  | Sidebar nhóm theo status ("Recents"), nay là mặc định: Needs input / Failed / Ready to review / Working / Done. Bot có mục "Needs you" cho mọi host. Có unread, mark unread, Pin to top. Đơn vị là **workspace**, không phải thread.                                        |
| 8   | Trạng thái Landing và Resolved                        | ❌  | Chưa có trạng thái "đang merge". "Done" và archive gần với Resolved nhưng chưa có cơ chế tự resolve khi PR merge. Có `autoArchiveAfterMerge` cho workspace, gần giống.                                                                                                      |
| 9   | Project instructions (16k)                            | 🟡  | System prompt chỉ đặt được **theo host**. Agent profile có `systemPrompt`. Plugin hook `agent.open.before` thêm được chỉ dẫn. Trong thực tế ngữ cảnh theo project đến từ CLAUDE.md / AGENTS.md của provider. Chưa có trường instructions theo project trong UI.             |
| 10  | Project memory tự động (MEMORY.md)                    | 🟡  | Chỉ Bot có memory (`~/alp-bot/MEMORY.md`, `projects/<name>.md`), agent khác không đọc. Auto memory của Claude CLI vẫn hoạt động vì provider tự xử lý, nhưng Alp không quản lý hay hiển thị.                                                                                 |
| 11  | Context pane: Files, Artifacts, Instructions, Memory  | 🟡  | Có Explorer sidebar (Files, Changes, PR) **theo workspace**, file panel Markdown/HTML/Image/Source, Side pane. Chưa có pane gom ở cấp project.                                                                                                                              |
| 12  | Artifacts và Custom view ghim                         | ❌  | Chưa có khái niệm artifact. Plugin có sẵn khối dựng: plugin screen, sidebar view, `addWorkspacePanel`, `HtmlFrame`.                                                                                                                                                         |
| 13  | Suggested threads và chip "Thử gửi"                   | ❌  | Chưa có. Gần nhất là slash command, question card, schedule template, plugin composer pill.                                                                                                                                                                                 |
| 14  | Scheduled task gắn project, mỗi lần chạy thành thread | 🟡  | Schedules chạy agent theo cron trong project bạn chọn, vừa làm lại theo kiểu claude.ai. Có Heartbeat. Schedule lưu `cwd` chứ không lưu `projectId`, chưa lọc theo project, chưa hiện trong project.                                                                         |
| 15  | PR tự lo: auto-fix CI, trả lời review                 | 🟡  | Có `subscribe_change_request`: agent nhận sự kiện check, comment, review và tự xử lý. Hỗ trợ GitHub, GitLab, Gitea, Forgejo, **rộng hơn Claude**. Có PR hint trên workspace, PR panel, worktree từ PR. Chưa bật auto-fix mặc định, chưa có hàng đợi "Waiting on reviewers". |
| 16  | Chạy khi gập laptop                                   | 🟡  | Daemon chạy trên máy hoặc server của mình. Đặt daemon trên server, Docker hoặc máy luôn bật thì có cùng hiệu quả. Máy cá nhân ngủ thì agent dừng.                                                                                                                           |
| 17  | Thông báo                                             | ✅  | Thông báo OS và push mobile, chỉnh theo từng sự kiện và từng thiết bị.                                                                                                                                                                                                      |
| 18  | Pause, Archive, Delete project                        | 🟡  | Có archive workspace và agent, xóa project. Chưa có Pause toàn project.                                                                                                                                                                                                     |
| 19  | Usage theo thread                                     | 🟡  | Có usage windows của provider. Chưa có token theo agent gom theo project.                                                                                                                                                                                                   |
| 20  | Tự chạy tiếp khi hết limit                            | ❌  | Chưa có.                                                                                                                                                                                                                                                                    |
| 21  | Share, mở cửa sổ mới, Prev/Next thread                | 🟡  | Có nhiều tab, side pane, phím tắt. Chưa có share link cho session.                                                                                                                                                                                                          |

### Alp hơn Claude Projects ở đâu

- **Local-first và tự host:** code, credential và file nằm trên máy mình. Không telemetry, Apache-2.0. Claude Projects mặc định chạy trên cloud của Anthropic và **không hỗ trợ** HIPAA, ZDR, CMEK.
- **Nhiều provider:** Claude Code, Codex, Copilot, OpenCode, Pi, ACP, provider tùy chỉnh. Subagent có thể dùng provider khác agent cha. Claude chỉ có Claude.
- **Nhiều host:** connected hosts và Bot điều khiển agent trên nhiều máy.
- **Có trên mọi bề mặt:** CLI, desktop, web, iOS/Android, relay mã hóa E2E. Claude Projects **không có** trên CLI và IDE.
- **Nhiều forge:** GitHub, GitLab, Gitea, Forgejo. Claude chỉ hỗ trợ github.com.
- **Hệ sinh thái mở:** plugin, SDK, Alp Hub (trigger từ GitHub, Slack, Discord, Linear), UtraCode workflow script có `parallel()` / `pipeline()`. Đây là kiểu điều phối xác định mà Claude Projects không có.
- **Cấu hình repo được áp dụng:** Alp chạy agent local nên `.mcp.json`, hooks và settings của repo vẫn có tác dụng. Cloud thread của Claude bỏ qua các file này.
- **Hạn chế ít hơn:** project không bị khóa vào một người theo nghĩa cloud, session nào cũng thuộc một project được, không có hạn mức 30 hay 100 lần mỗi giờ.

### Alp đang thiếu những gì (xếp theo khoảng cách trải nghiệm)

1. **Không có trang Project.** Claude lấy project làm trung tâm: chat, thread, context, lịch, tất cả ở một chỗ. Ở Alp những thứ đó rải ra sidebar, Bot, Settings/UtraCode và Schedules.
2. **Không có coordinator theo project.** Bot gần nhất về hành vi nhưng là bot toàn cục.
3. **Không có instructions và memory theo project** mà mọi agent cùng đọc.
4. **Không có artifact hay custom view.**
5. **Không có trạng thái gắn với PR** (Ready for review / Landing / Resolved) hay vòng đời thread tự đóng.

## 4. Đề xuất ưu tiên cho Alp

Mỗi bước có giá trị riêng và dùng lại cấu trúc Alp đang có.

**P1: Project Instructions và Project Memory** (công ít, giá trị cao)

- Thêm trường `instructions` cho project. Lưu trong `alp.json` để đi theo repo, hoặc trong `projects.json` để giữ cục bộ.
- Thêm thư mục memory `$ALP_HOME/projects/<id>/memory/MEMORY.md`.
- Daemon chèn cả hai vào system prompt khi tạo agent trong project, bằng cơ chế như `appendSystemPrompt`.
- Đưa thêm một tool `remember` / `forget` để agent tự ghi memory.
- Bot memory (`projects/<name>.md`) có thể chuyển sang dùng chung cơ chế này.
- UI: thêm mục "Instructions" và "Memory" vào Project settings.

**P2: Trang Project Overview**

- Mở trang mới khi bấm vào tên project.
- **Tab Threads:** gom agent và workspace của project theo status. Dùng lại `sidebar-status-view-model`, đổi đơn vị từ workspace sang agent.
- **Tab Context:** Instructions, Memory, file `.md`/`.html` mà agent tạo ra.
- **Tab Schedules:** lọc theo project. Cần lưu `projectId` hoặc `projectKey` vào schedule, có tag COMPAT cho schedule cũ chỉ có `cwd`.
- Lưu ý routing: đọc `docs/expo-router.md` trước khi thêm route.

**P3: Coordinator theo project**

- Mở rộng Bot thành "Project coordinator": mỗi project có một agent `alp.coordinator` riêng.
- Dùng lại `create_agent`, `subscribe_agent` và UtraCode Worker.
- Coordinator viết báo cáo theo nhóm Needs you / Running / Done / Waiting và đề xuất thread (suggested threads), hiển thị bằng question card có sẵn.
- Giữ nguyên ưu thế: thread có thể chạy bất kỳ provider nào, trên bất kỳ host nào.

**P4: Vòng đời thread gắn PR**

- Thêm trạng thái suy ra từ PR hint đang có (`reviewDecision`, checks, merge queue): **Ready for review**, **Landing**, **Resolved**.
- Tự resolve khi PR merge, mở rộng từ `autoArchiveAfterMerge`.
- Tùy chọn bật `subscribe_change_request` mặc định cho agent có PR, tương đương auto-fix.

**P5: Artifacts và Custom view**

- Đánh dấu file do agent tạo ra là artifact và ghim lên trang Project.
- Render bằng `HtmlFrame` hoặc Markdown preview có sẵn.
- Có thể làm trước dưới dạng plugin để thử UX.

**P6: Những thứ nhỏ**

- Goal hoặc mô tả project khi tạo.
- Chip gợi ý câu nhắn.
- Pause toàn project.
- Usage theo project.
- Tự chạy tiếp khi hết limit.

## 5. Ghi chú về độ tin cậy

- Các mục **Custom view**, chip "Thử gửi", chấm chưa đọc, tìm kiếm thread và "Bước x trên y" là do em **tự quan sát** trên project mẫu. Tài liệu chính thức chưa nhắc tới.
- Các con số "200 thread mỗi ngày" và "mặc định Opus" chỉ có ở viableedge, **chưa xác minh**. Ngày ra mắt 17/09/2026 đã khớp với blog chính thức (mục 6).
- Một bài viết nói Team và Enterprise chưa dùng được. Tài liệu chính thức nói dùng được nếu Owner bật 3 setting: Cloud sessions, Chat and Cowork unified, Project coordinator.

## 6. Vì sao Claude chọn agent điều phối (theo blog chính thức)

Nguồn: bài "Projects redesigned: from folder to conversation" trên blog Claude, ghi ngày 17/09/2026, không ghi tác giả. Bài ngắn (5 phút đọc) và **không trực tiếp so sánh** với việc chạy nhiều session riêng. Lý do phải đọc ra từ cách bài đặt vấn đề.

### Lý do bài viết nêu

| Vấn đề                        | Trích nguyên văn                                                                                                                           | Ý nghĩa                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Người dùng phải tự điều phối  | "Managing multiple sessions across a build used to require you to divide the work, juggle handoffs, and stitch the results back together." | **Lý do chính.** Chạy nhiều session thì người dùng phải tự chia việc, tự chuyển giao giữa các session, tự ghép kết quả. Coordinator nhận ba việc đó. |
| Giao việc như giao cho trợ lý | "Brief Claude in the project the way you'd brief a chief of staff and it routes work to new or pre-existing threads."                      | Người dùng chỉ nêu mục tiêu. Claude tự giới hạn phạm vi, giao việc, chạy song song, xem lại kết quả và ghép thành phẩm.                              |
| Song song                     | "Projects can run several threads at once, and each one is a full Claude Code session."                                                    | Mỗi thread vẫn là một session đầy đủ. Coordinator không thay session, nó quản lý các session.                                                        |
| Memory chung                  | "Every thread now adds to and draws from a shared memory, reducing the need for complex prompt engineering."                               | Không phải dặn lại từ đầu cho từng session.                                                                                                          |
| Chạy khi vắng mặt             | "it keeps working after you step away from your computer."                                                                                 | Thread chạy trên cloud, mỗi thread một branch và một bản sao repo.                                                                                   |
| Điện thoại                    | "You can steer progress throughout, even from your phone."                                                                                 | Chỉ có một câu này về mobile.                                                                                                                        |

**Bài không nêu:**

- Giới hạn context window không được nêu làm lý do. Đây là suy luận của em ở câu trả lời trước, không phải lý do Anthropic đưa ra.
- Không có số liệu, khảo sát người dùng hay chỉ số nào.
- Không giải thích vì sao bỏ kiểu "folder" cũ. Chỉ nói project cũ trên Pro/Max vẫn chạy như trước và sẽ được nâng cấp dần.

### Cái giá và giới hạn bài thừa nhận

- **Quota:** "projects can reach usage limits faster". Cách giảm là cho chọn **model và effort riêng cho coordinator và cho thread**, kèm màn usage theo project.
- **Đụng code:** nếu nhiều thread sửa cùng chỗ thì "resolved as a merge conflict just like any other PR". Không có cơ chế riêng.
- **Chạy local:** lúc đăng bài, thread chỉ chạy trên cloud và chạy local "coming very soon". Tài liệu hiện tại cho thấy tính năng này đã có (qua Remote Control).
- **Rollout:** bắt đầu từ một nhóm Pro/Max, rồi mở rộng sang Team/Enterprise, sau đó sang chat và Cowork.

### Chi tiết khác trong bài

- Mỗi project có một **library** gom file người dùng thêm vào và artifact Claude tạo ra. Đây là tab Context/Artifacts em đã thấy trên giao diện.
- Người dùng chỉnh được coordinator: **báo cáo thường xuyên đến đâu, mở thread mới thường đến đâu, báo chi tiết đến đâu**. Memory nhớ cả sự kiện của project (ví dụ "release dời sang thứ Sáu") lẫn phong cách của người dùng.
- Khi mới tạo project, Claude tự **đề xuất việc có thể làm ngay**.

### Bài học cho Alp

1. **Thứ cần giải quyết là gánh điều phối của người dùng, không phải giới hạn kỹ thuật.** Alp đang theo mô hình "nhiều session riêng, người dùng tự điều phối". Sidebar nhóm theo trạng thái chỉ giảm được việc theo dõi, chưa giảm được việc chia việc, chuyển giao và ghép kết quả.
2. **Coordinator quản lý session chứ không thay session.** Hướng mockup đi đúng hướng này: subagent vẫn là agent session đầy đủ, coordinator chỉ có thêm danh sách tổng quan, báo cáo và memory.
3. **Cho chọn model riêng cho coordinator và cho subagent** là cách Claude giảm chi phí. Alp làm được tốt hơn vì đa provider: coordinator dùng model rẻ, subagent dùng provider hợp với từng việc.
4. **Memory chung giữa các thread** được Anthropic coi là một nửa giá trị ("reducing the need for complex prompt engineering"). Điều này củng cố ưu tiên P1 (instructions và memory theo project).
5. **Tùy chỉnh mức báo cáo** (tần suất check-in, mức chi tiết) nên có trong chế độ Điều phối của Alp. Có thể làm thành vài lựa chọn trong system prompt, chưa cần UI.

## Nguồn

- [Claude blog: Projects redesigned: from folder to conversation](https://claude.com/blog/projects-redesigned)

- [Claude Code docs: Projects](https://code.claude.com/docs/en/claude-projects)
- [Claude Code docs: Routines / scheduled tasks](https://code.claude.com/docs/en/routines)
- [Claude Code docs: Permission modes](https://code.claude.com/docs/en/permission-modes)
- [Claude Code docs: Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web)
- [Claude Code docs: Memory](https://code.claude.com/docs/en/memory)
- [claudecodeguide.dev: Projects pattern](https://claudecodeguide.dev/docs/patterns/projects)
- [viableedge: Claude Code Projects](https://www.viableedge.com/blog/claude-code-projects)
- [xiaohu.ai: Claude Code Projects](https://xiaohu.ai/en/article/claude-code-projects/)
- [mirasim.ai: Claude Code Projects](https://mirasim.ai/writing/claude-code-projects)
- [explainx.ai: Projects beta cloud threads](https://explainx.ai/blog/claude-code-projects-beta-cloud-threads-2026)
- Alp: `docs/agent-lifecycle.md`, `docs/bot.md`, `docs/utracode.md`, `docs/data-model.md`, `docs/connected-hosts.md`, `docs/notifications.md`, `docs/forge-providers.md`, `packages/app/src/subagents/track.tsx`, `packages/app/src/hooks/sidebar-status-view-model.ts`, `packages/app/src/bot/`, `packages/app/src/screens/project-settings-screen.tsx`, `packages/server/src/server/agent/tools/alp-tools.ts`
