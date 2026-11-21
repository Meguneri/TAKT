#!/bin/sh
set -eu
TASK_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TASK_SOURCE="$TASK_ROOT/macos-native/Assets/TaktSwift.png"
TASK_ICONSET="$TASK_ROOT/macos-native/.build/icon-assets/TaktSwift.iconset"
TASK_DEST="$TASK_ROOT/macos-native/.build/icon-assets/TaktSwift.icns"
mkdir -p "$TASK_ICONSET"
# Packaging only: retain the generated alpha and supply every native Retina size.
for TASK_SIZE in 16 32 128 256 512; do
    sips -z "$TASK_SIZE" "$TASK_SIZE" "$TASK_SOURCE" --out "$TASK_ICONSET/icon_${TASK_SIZE}x${TASK_SIZE}.png" >/dev/null
    TASK_RETINA=$((TASK_SIZE * 2))
    sips -z "$TASK_RETINA" "$TASK_RETINA" "$TASK_SOURCE" --out "$TASK_ICONSET/icon_${TASK_SIZE}x${TASK_SIZE}@2x.png" >/dev/null
done
iconutil -c icns "$TASK_ICONSET" -o "$TASK_DEST"
printf 'Prepared native icon: %s\n' "$TASK_DEST"
