#!/bin/bash
# 在 npx cap add ios 之後執行：App 名稱、只支援直向、加密聲明、App 圖示。
set -euo pipefail
cd "$(dirname "$0")"
PL=ios/App/App/Info.plist
PB=/usr/libexec/PlistBuddy
setkey() { "$PB" -c "Set :$1 $3" "$PL" 2>/dev/null || "$PB" -c "Add :$1 $2 $3" "$PL"; }
setkey CFBundleDisplayName string "短線練習"
setkey ITSAppUsesNonExemptEncryption bool false
"$PB" -c "Delete :UISupportedInterfaceOrientations" "$PL" 2>/dev/null || true
"$PB" -c "Add :UISupportedInterfaceOrientations array" "$PL"
"$PB" -c "Add :UISupportedInterfaceOrientations:0 string UIInterfaceOrientationPortrait" "$PL"
ICON=ios/App/App/Assets.xcassets/AppIcon.appiconset
mkdir -p "$ICON"
rm -f "$ICON"/*.png
cp icon-1024.png "$ICON/AppIcon-1024.png"
cat > "$ICON/Contents.json" <<'JSON'
{
  "images" : [ { "filename" : "AppIcon-1024.png", "idiom" : "universal", "platform" : "ios", "size" : "1024x1024" } ],
  "info" : { "author" : "xcode", "version" : 1 }
}
JSON
echo "Info.plist:"; "$PB" -c "Print" "$PL" | head -60
