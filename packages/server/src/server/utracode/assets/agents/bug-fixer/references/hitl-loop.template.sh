#!/usr/bin/env bash
# Script cho agent hoặc người chạy trong terminal; KHÔNG phải workflow script của UtraCode.
# Dùng khi vòng phản hồi cần người thật thao tác (bấm nút trong UI, đăng nhập, ...).
# Chép tệp này ra /tmp, sửa các bước ở dưới rồi chạy. Người dùng làm theo hướng dẫn trong terminal,
# agent đọc phần "Captured" ở cuối.
#
# Nguồn: chỉnh từ hitl-loop.template.sh của bug-loop (mattpocock/skills, MIT).
#
# Cách dùng:
#   bash hitl-loop.template.sh
#
# Hai hàm trợ giúp:
#   step "<hướng dẫn>"        → hiện hướng dẫn, chờ Enter
#   capture VAR "<câu hỏi>"   → hiện câu hỏi, đọc câu trả lời vào VAR
#
# `capture` in lại giá trị ra terminal nên agent đọc được: chỉ capture quan sát,
# việc đăng nhập để người dùng tự làm bằng `step`. Không capture secret.

set -euo pipefail

step() {
  printf '\n>>> %s\n' "$1"
  read -r -p "    [Enter khi xong] " _
}

capture() {
  local var="$1" question="$2" answer
  printf '\n>>> %s\n' "$question"
  read -r -p "    > " answer
  printf -v "$var" '%s' "$answer"
}

# --- sửa từ đây ---------------------------------------------------------

step "Mở app tại http://localhost:3000 và đăng nhập."

capture ERRORED "Bấm nút 'Export'. Có lỗi không? (y/n)"

capture ERROR_MSG "Dán nội dung lỗi (hoặc 'none'):"

# --- sửa đến đây --------------------------------------------------------

printf '\n--- Captured ---\n'
printf 'ERRORED=%s\n' "$ERRORED"
printf 'ERROR_MSG=%s\n' "$ERROR_MSG"
