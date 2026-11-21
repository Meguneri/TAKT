#!/bin/sh
set -eu
TASK_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TASK_PACKAGE="$TASK_ROOT/macos-native-prototype"
TASK_APP="$TASK_ROOT/artifacts/apps/Takt-Native-Prototype.app"
# Isolated app identifier, isolated compilation directory, no production signing/update feed.
# Retain SPM caches for repeat builds; never clean here.
swift run --package-path "$TASK_PACKAGE" PrototypeCoreChecks
swift build --package-path "$TASK_PACKAGE" -c release
TASK_BIN=$(swift build --package-path "$TASK_PACKAGE" -c release --show-bin-path)
"$TASK_BIN/TaktNativePrototype" --interaction-checks
mkdir -p "$TASK_APP/Contents/MacOS" "$TASK_APP/Contents/Resources"
cp "$TASK_BIN/TaktNativePrototype" "$TASK_APP/Contents/MacOS/TaktNativePrototype"
cp "$TASK_PACKAGE/Info.plist" "$TASK_APP/Contents/Info.plist"
cp "$TASK_ROOT/src-tauri/icons/icon.icns" "$TASK_APP/Contents/Resources/icon.icns"
cp "$TASK_ROOT/static/icons/app-icon-512.png" "$TASK_APP/Contents/Resources/app-icon-512.png"
cp "$TASK_ROOT/static/images/cosmos-real-sky.jpg" "$TASK_APP/Contents/Resources/cosmos-real-sky.jpg"
cp "$TASK_ROOT/static/images/README.md" "$TASK_APP/Contents/Resources/Image-Credits.md"
codesign --force --sign - "$TASK_APP"
codesign --verify --deep --strict "$TASK_APP"
printf 'Prepared native prototype: %s\n' "$TASK_APP"
