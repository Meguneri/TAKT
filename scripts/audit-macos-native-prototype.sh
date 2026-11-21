#!/bin/sh
set -eu
TASK_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TASK_APP="$TASK_ROOT/artifacts/apps/Takt-Native-Prototype.app"
TASK_BIN="$TASK_APP/Contents/MacOS/TaktNativePrototype"
TASK_OUT="$TASK_ROOT/output/ui-audit/native-prototype-0.3.0"
test -x "$TASK_BIN"
mkdir -p "$TASK_OUT"
# Only our app's off-screen in-memory fixtures; no screen capture, account or network.
"$TASK_BIN" --snapshot "$TASK_OUT/wide.png"
"$TASK_BIN" --compact --snapshot "$TASK_OUT/compact.png"
"$TASK_BIN" --return-fixture --snapshot "$TASK_OUT/return-wide.png"
"$TASK_BIN" --return-fixture --minimum --snapshot "$TASK_OUT/return-minimum.png"
"$TASK_BIN" --focus --minimum --snapshot "$TASK_OUT/focus-minimum.png"
"$TASK_BIN" --source-fixture --snapshot "$TASK_OUT/source-wide.png"
"$TASK_BIN" --compact --clean --snapshot "$TASK_OUT/clean-compact.png"
"$TASK_BIN" --groups --minimum --snapshot "$TASK_OUT/groups-minimum.png"
"$TASK_BIN" --calls --minimum --snapshot "$TASK_OUT/calls-minimum.png"
