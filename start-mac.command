#!/bin/sh
# Starts Loop AI on macOS. Double-click this file, or run it from a terminal.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22 이상이 필요합니다. https://nodejs.org 에서 설치한 뒤 이 파일을 다시 실행해 주세요."
  printf "Enter를 누르면 닫힙니다. "
  read -r _
  exit 1
fi
exec node bin/loop-ai.js "$@"
