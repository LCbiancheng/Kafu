#!/bin/bash
# 构建 macOS 原生客户端到 ~/Desktop/抢单助手.app
set -e
cd "$(dirname "$0")"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/抢单助手.app"
DEST="$HOME/Desktop/抢单助手.app"
ICONSET="$TMP/M4.iconset"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$ICONSET"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" M4.png --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size*2))" "$((size*2))" M4.png --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/M4.icns"
swiftc -parse-as-library -O -target arm64-apple-macos13.0 -o "$TMP/GrabApp" \
  GrabApp.swift -framework SwiftUI -framework AppKit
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
  <key>CFBundleIconFile</key><string>M4.icns</string>
  <key>CFBundleVersion</key><string>1.1</string>
  <key>CFBundleShortVersionString</key><string>1.1</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
mkdir -p "$HOME/Desktop"
ditto "$APP" "$DEST"
codesign --verify --deep --strict "$DEST"
echo "已构建：${DEST}（双击即可运行）"
