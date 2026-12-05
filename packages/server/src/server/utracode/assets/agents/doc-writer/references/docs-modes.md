# Bốn mode tài liệu: init, update, migrate, summarize

Dùng cho `update-documentation`. **Không viết hay sửa code**; chỉ sửa tệp tài liệu trong phạm vi sở hữu. Tài liệu chỉ cam kết điều đã đối chiếu với mã, cấu hình, test hoặc lệnh chạy thật. Thư mục và cấu trúc tài liệu theo quy ước của repo; repo chưa có quy ước thì dùng bộ khung bên dưới (mặc định `docs/`). Đọc `AGENTS.md` (hoặc `CLAUDE.md` nếu chưa có) và bảng chỉ mục docs của nó trước khi đọc hay viết bất kỳ tài liệu nào. Ngưỡng cỡ tệp lấy từ cấu hình repo (`docs.maxLoc`), mặc định 800 dòng.

## Bộ khung AGENTS.md (cho repo chưa có quy ước docs)

Repo đã có quy ước riêng (bảng docs trong `AGENTS.md`/`CLAUDE.md`, thư mục docs, ADR) thì giữ và làm theo, không dựng lại bộ này; muốn chuyển sang bộ này thì dùng mode migrate. Chưa có thì mode init dựng:

- `AGENTS.md`, **≤150 dòng**: repo map, lệnh build/test, luật quan trọng, **bảng chỉ mục docs** (mỗi doc một dòng "What's in it"), luật viết docs bên dưới. Quá 150 dòng thì tách phần trỏ có điều kiện sang `docs/agents-md-refs/` và để lại con trỏ.
- `CLAUDE.md`: chỉ tạo bản một dòng `@AGENTS.md` khi `CLAUDE.md` **chưa tồn tại**. Đã có nội dung thì giữ nguyên; chỉ thêm dòng tham chiếu `@AGENTS.md` khi handoff cho phép, và chỉ chuyển lệnh/luật sang `AGENTS.md` khi được giao.
- `docs/architecture.md`, `docs/glossary.md` (khi repo có thuật ngữ riêng), các doc theo chủ đề thật sự có nội dung.
- `docs/decisions/README.md` (bảng `ADR | Status | Job`) và `docs/decisions/NNNN-<slug>.md` (Context, Decision, Consequences, Status), chỉ cho quyết định **còn hiệu lực**; quyết định bị thay thì bỏ hoặc ghi Superseded.
- Plan và report làm việc ở `plans/` là tạm (thêm vào `.gitignore` nếu người dùng đã chọn như vậy); không dẫn nó như tài liệu.

### Luật viết docs (init và update đều áp dụng)

- **Integrate, don't append**: sửa vào đúng chỗ của sự kiện, không thêm đoạn "cập nhật" ở cuối.
- **One fact, one doc**: mỗi sự kiện ở đúng một tài liệu; chỗ khác chỉ link.
- **Don't document logic**: chỉ ghi lý do, gotcha và ràng buộc liên module, dẫn `tệp:dòng` thay vì dán code; thông tin cấp code để trong comment.
- Quyết định đổi thì viết lại hoặc xoá, không chồng thêm.
- **Bảng chỉ mục**: thêm, xoá hoặc đổi tên doc thì sửa bảng chỉ mục docs của repo trong cùng thay đổi, rồi kiểm mọi link trong bảng. Bảng chỉ mục là bảng mà repo đang dùng (`AGENTS.md`, `CLAUDE.md` hoặc `docs/README.md`), không mặc định chỉ `AGENTS.md`.

## Tập tài liệu dự phòng

Chỉ dùng khi repo chưa có quy ước và người dùng không muốn bộ khung AGENTS.md. Chỉ tạo tệp phù hợp với repo; không tạo tệp rỗng cho đủ bộ. README giữ dưới 300 dòng.

| Tệp | Nội dung |
|---|---|
| `README.md` | giới thiệu, cài đặt, chạy nhanh |
| `docs/project-overview-pdr.md` | tổng quan, mục tiêu, yêu cầu sản phẩm |
| `docs/codebase-summary.md` | cấu trúc thư mục, module chính |
| `docs/code-standards.md` | cấu trúc mã, quy ước |
| `docs/system-architecture.md` | kiến trúc, luồng dữ liệu |
| `docs/project-roadmap.md` | lộ trình, trạng thái |
| `docs/deployment-guide.md`, `docs/design-guidelines.md` | tùy chọn, chỉ khi repo có nội dung thật |

## Mode init

Repo chưa có hoặc có rất ít tài liệu.

1. Ước lượng quy mô (số tệp, LOC theo thư mục; bỏ `.git`, `node_modules`, cache, secret). Chia vùng theo thư mục thực sự tồn tại, không cứng đường dẫn.
2. Khảo sát vùng (explorer song song, mỗi vùng một member, tối đa 4), gộp thành tóm tắt ngữ cảnh.
3. Viết bộ tài liệu (bộ khung AGENTS.md hoặc theo quy ước sẵn có) từ tóm tắt; mỗi khẳng định về hành vi phải truy được về mã.
4. Kiểm cỡ tệp và link (xem dưới).

## Mode update

Đã có tài liệu, cần khớp với mã hiện tại hoặc với thay đổi gần đây.

1. Khảo sát như init, nhưng thu hẹp vào vùng thay đổi nếu handoff nêu (diff, commit, tính năng).
2. **Đọc tài liệu hiện có song song** theo bảng fan-out. Mỗi reader trả: mục đích, các mục chính, chỗ nghi lỗi thời. Reader chỉ đọc.
3. Sửa tài liệu: đối chiếu từng chỗ nghi lỗi thời với mã; sửa hoặc xóa nội dung sai, không chỉ thêm, theo luật viết docs ở trên. Giữ thuật ngữ và vị trí hiện có của repo. Cập nhật bảng chỉ mục khi thêm hoặc xoá doc.
4. Kiểm cỡ tệp và link.

| Số tệp tài liệu | Reader |
|---|---|
| 1–3 | không chia; lead đọc trực tiếp |
| 4–6 | 2–3 |
| ≥7 | 4–5 (**tối đa 5**) |

Chia theo LOC: tệp lớn nhất có reader riêng, các reader không chồng tệp. Ít tệp nhưng rất dài (≥ ~1000 dòng) thì có thể tách một tệp theo đoạn.

## Mode migrate

Repo đã có docs theo quy ước riêng (README, `docs/` tự đặt, CLAUDE.md dài…), người dùng muốn chuyển sang bộ khung AGENTS.md. Không dùng cho repo đã có bộ khung (dùng update).

1. Khảo sát mã và đọc toàn bộ docs hiện có như update (reader song song theo bảng fan-out, chỉ đọc).
2. **Bảng ánh xạ**: mỗi tệp/mục cũ một dòng `nguồn | đích | hành động | lý do`. Hành động: giữ, chuyển vào doc X, chuyển thành ADR (`docs/decisions/NNNN-*.md`, chỉ quyết định còn hiệu lực), xoá vì lỗi thời hoặc trùng. Nội dung chỉ chuyển sau khi đối chiếu với mã.
3. Viết bộ khung mới theo mục "Bộ khung AGENTS.md" và luật viết docs; tệp cũ chưa bị đụng.
4. **Cổng xoá**: trước khi xoá hoặc gộp tệp cũ, dừng và báo `[CẦN QUYẾT ĐỊNH]` kèm bảng ánh xạ. Chỉ xoá sau khi được duyệt (hoặc handoff đã cho phép rõ). Chưa duyệt thì chỉ commit phần tạo mới.
5. `CLAUDE.md` đã có nội dung: giữ nguyên, chỉ thêm dòng `@AGENTS.md`; chuyển luật/lệnh từ đó sang `AGENTS.md` chỉ khi được duyệt (đưa vào cùng `[CẦN QUYẾT ĐỊNH]`). `README.md` giữ (giới thiệu, cài đặt); chỉ bỏ phần trùng với docs mới khi được duyệt.
6. Kiểm cỡ tệp và link; sửa mọi link trỏ tới tệp đã chuyển hoặc xoá.

## Mode summarize

Làm nhanh, chỉ cập nhật `codebase-summary.md` (hoặc tệp tóm tắt của repo) theo chủ đề được nêu (mặc định: tất cả). **Không quét toàn bộ codebase** trừ khi handoff yêu cầu; dựa vào tài liệu và cấu trúc thư mục, đọc mã ở các điểm cần xác minh. Báo rõ phần nào chưa đối chiếu với mã.

## Kiểm cỡ tệp

```bash
wc -l docs/*.md README.md 2>/dev/null | sort -rn
wc -l AGENTS.md 2>/dev/null   # ≤150 nếu repo dùng bộ khung AGENTS.md
```

Tệp vượt ngưỡng thì tách theo chủ đề (có mục lục và link giữa các tệp) trong cùng lượt nếu tách rõ ràng. Không tách được thì ghi tệp và số dòng vượt vào `Unknown/risk` để Main quyết (`[CẦN QUYẾT ĐỊNH]`: tách hay giữ).

## Validate link và tham chiếu

Chạy sau khi sửa và dán output:

- Link nội bộ `[..](path)` và neo `#...`: tệp đích có tồn tại không (`test -e`); gồm mọi link trong bảng chỉ mục của `AGENTS.md`.
- Đường dẫn mã, tên hàm, khóa cấu hình, lệnh được nhắc: còn có trong repo không (`grep`/`ls`).
- Lệnh mẫu: chạy nếu an toàn và môi trường cho phép; không chạy được thì ghi "chưa chạy" kèm lý do.
- Repo có script kiểm tài liệu riêng thì chạy nó; không có thì dùng các lệnh trên. Cảnh báo không chặn nhưng phải nằm trong Kiểm chứng.
- Link ra ngoài: chỉ kiểm khi có mạng và liên quan tới thay đổi; không đoán.

## Ranh giới

- Không sửa mã, test, cấu hình. Phát hiện lỗi trong mã thì ghi vào `Unknown/risk`, không sửa.
- Commit tài liệu chỉ khi brief cấp quyền, stage đúng path (`writer-rules.md`).
- Không bịa tính năng, số liệu hay lệnh để tài liệu "đầy đủ". Thiếu thông tin thì ghi chỗ trống.
