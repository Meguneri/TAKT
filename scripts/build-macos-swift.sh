#!/bin/sh
set -eu
TASK_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TASK_PACKAGE="$TASK_ROOT/macos-native"
TASK_APP="$TASK_ROOT/artifacts/apps/Takt-Swift.app"
sh "$TASK_ROOT/scripts/prepare-macos-swift-icon.sh"
swift run --package-path "$TASK_PACKAGE" TaktMacChecks
swift build --package-path "$TASK_PACKAGE" -c release --product TaktMac
TASK_BIN=$(swift build --package-path "$TASK_PACKAGE" -c release --show-bin-path)
mkdir -p "$TASK_APP/Contents/MacOS" "$TASK_APP/Contents/Resources"
cp "$TASK_BIN/TaktMac" "$TASK_APP/Contents/MacOS/TaktMac"
cp "$TASK_PACKAGE/Info.plist" "$TASK_APP/Contents/Info.plist"
cp "$TASK_PACKAGE/.build/icon-assets/TaktSwift.icns" "$TASK_APP/Contents/Resources/TaktSwift.icns"
cp "$TASK_PACKAGE/.build/icon-assets/TaktSwift.iconset/icon_512x512.png" "$TASK_APP/Contents/Resources/app-icon-512.png"
cp "$TASK_ROOT/output/concepts/takt-studio-assets/coast.jpg" "$TASK_APP/Contents/Resources/coast.jpg"
cp "$TASK_ROOT/static/images/cosmos-real-sky-fast.jpg" "$TASK_APP/Contents/Resources/cosmos-real-sky-fast.jpg"
cp "$TASK_PACKAGE/Assets/call-engine.js" "$TASK_APP/Contents/Resources/call-engine.js"
python3 "$TASK_ROOT/scripts/sign-macos-swift.py" "$TASK_APP"
printf 'Prepared Swift alpha: %s\n' "$TASK_APP"
