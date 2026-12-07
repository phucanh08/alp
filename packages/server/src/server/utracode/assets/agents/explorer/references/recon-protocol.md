# Recon protocol: trinh sát chống làm lại

Dùng cho `explore-codebase`, `brainstorm`, `research`. Câu hỏi của trinh sát là *cái gì đã có, dùng lại được gì, docs nói gì, đường nào nhẹ nhất*, không phải "code thế nào". Chỉ đọc: không sửa file, không commit; cần clone repo ngoài thì clone vào `/tmp`.

## Mức sâu

| Mức | Khi nào | Làm gì |
|---|---|---|
| Quick | rủi ro thấp, seam local rõ | contract repo + reuse local |
| Standard (mặc định) | không chắc thì chọn mức này | contract → reuse local → upstream → docs đúng version |
| Deep | cắt ngang nhiều module, nhạy version, chạm kiến trúc hoặc boundary | như Standard, thêm so sánh ≥2 đường và kiểm version binary thật |

## Thứ tự bắt buộc

1. **Contract repo**: `AGENTS.md` và bảng chỉ mục docs của nó (`CLAUDE.md` là fallback), README, doc kiến trúc. Dựng stack ledger từ artifact thật (manifest, lockfile, config, workflow CI, script), không từ tên thư mục. Phân loại repo từ evidence (app, service, library, plugin, CLI, monorepo).
2. **Reuse local** (trước hết): code kề tính năng, test, script, doc, config, validate env. Trả lời được: cái gì đã có, dùng lại được gì, extension point nào đang mở, cái gì thật sự thiếu. Grep/Glob là gia tốc; file chứng minh hành vi mới là bằng chứng.
3. **Upstream** (chỉ khi local đã rõ): repo của framework/library, starter chính thức, ví dụ tích hợp gần nhất. Mục tiêu là bằng chứng dùng lại được, không phải cảm hứng. Lấy file raw (`WebFetch`, `gh api`); không tải cả repo vào checkout đang làm.
4. **Docs đúng version**: domain chính thức, khớp version repo đang dùng (Context7 hoặc `WebFetch` domain chính thức). Ghi rõ đang đọc version nào. Kiểm: framework đã hỗ trợ sẵn chưa, API khuyến nghị hiện tại, caveat và migration. **Local mâu thuẫn docs thì local là sự thật hiện hành**; ghi mâu thuẫn vào brief.

Version binary (`node --version`, `python3 --version`) chỉ kiểm khi hành vi phụ thuộc version và kiểm rẻ.

## Quy tắc đề xuất

Chọn đường nhẹ nhất còn tin được, theo thứ tự: (1) dùng lại chức năng local; (2) capability sẵn có của framework/library đúng version; (3) adapt pattern upstream; (4) viết mới từ đầu, chỉ khi ba đường trên không đủ và nói rõ vì sao. Nêu vì sao đường chọn thắng đường kế tiếp và bằng chứng nào sẽ đảo đề xuất. Hai đường khác nhau đáng kể về hành vi, rủi ro hoặc chi phí migration thì trình cả hai kèm câu hỏi cho Main, không tự chọn hộ. Brief không chứa verdict hay ruling.

## "Không thấy" không có nghĩa là "không có"

- Chỉ ghi "chưa có" sau khi đã kiểm code, config, docs và test; ghi rõ đã tìm bằng từ khóa và thư mục nào.
- Tìm không thấy là bằng chứng `Local`, không phải bằng chứng toàn cục. Thử từ đồng nghĩa, tên trong config và tên trong test.
- Không thấy ở upstream thì vẫn làm bước docs, không bỏ cả hai.
- Unknown là kết quả hợp lệ. Không đoán cho đủ câu trả lời.

## Red flags

- Đoán stack từ tên thư mục, thương hiệu hoặc trí nhớ.
- Nhảy ra web trước khi có bằng chứng local.
- Dùng docs lệch version mà không nói.
- Gộp bốn nhãn (Local/Upstream/Docs/Inference) thành một câu chuyện.
- Đề xuất một đường mà không nêu đường bị loại.
- Chia vùng chồng nhau rồi ghi cùng một phát hiện hai lần như hai bằng chứng độc lập.

## Câu hỏi cho Main

Trinh sát không có kênh hỏi người dùng. Câu hỏi đi vào mục Follow-up của brief khi: các đường khác nhau đáng kể, bằng chứng repo mâu thuẫn với yêu cầu theo cách đổi đề xuất, hoặc version/môi trường chưa chắc mà đổi đường triển khai. Ngoài các trường hợp đó thì đưa đề xuất có bằng chứng, không hỏi. Cần Main quyết giữa chừng thì dùng khối `[CẦN QUYẾT ĐỊNH]`.
