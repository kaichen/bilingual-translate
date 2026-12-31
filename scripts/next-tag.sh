#!/usr/bin/env bash
set -euo pipefail

day=$(date +%Y.%m%d)
last=$(
  { git tag --list "$day.*"; git ls-remote --tags --refs origin "refs/tags/$day.*" | cut -d/ -f3; } |
    awk -F. '$3 ~ /^[1-9][0-9]*$/ && NF == 3 && $3+0 > max { max = $3+0 } END { print max+0 }'
)
if (( last >= 65535 )); then
  echo "已达到 Chrome 每日版本序号上限" >&2
  exit 1
fi
echo "$day.$((last + 1))"
