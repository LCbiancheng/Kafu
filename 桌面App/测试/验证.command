#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -f "$work/Tests.swift" "$work/Tests"; rmdir "$work"' EXIT
# 和模型放在同一文件以回放私有的成功、失败回调，不启动应用或向服务器发送请求。
sed '/^\/\/ MARK: - 格式化/,$d' ../GrabApp.swift > "$work/Tests.swift"
cat 同步统计.swift >> "$work/Tests.swift"
swiftc -parse-as-library -target arm64-apple-macos13.0 "$work/Tests.swift" -o "$work/Tests"
"$work/Tests"
