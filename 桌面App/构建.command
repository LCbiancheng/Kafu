#!/bin/bash
# 构建 macOS 原生客户端到 ~/Desktop/抢单助手.app
set -e
cd "$(dirname "$0")"
APP="$HOME/Desktop/抢单助手.app"
TMP=$(mktemp -d)
swiftc -parse-as-library -O -target arm64-apple-macos13.0 -o "$TMP/GrabApp" \
  GrabApp.swift -framework SwiftUI -framework AppKit
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$TMP/GrabApp" "$APP/Contents/MacOS/抢单助手"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>抢单助手</string>
  <key>CFBundleDisplayName</key><string>抢单助手</string>
  <key>CFBundleExecutable</key><string>抢单助手</string>
  <key>CFBundleIdentifier</key><string>local.grabassistant.app</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
rm -rf "$TMP"
echo "已构建：$APP（双击即可运行）"
