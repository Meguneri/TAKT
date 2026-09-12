#!/bin/sh
set -eu

usage() {
  printf 'Usage: %s [--dry-run]\n' "$0"
}

dry_run=0
case "${1:-}" in
  '') ;;
  --dry-run) dry_run=1 ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then
  usage >&2
  exit 2
fi

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
total_kib=0
path_count=0

for relative_path in \
  .pytest_cache \
  .test-tmp \
  .build-temp \
  .audit-playwright \
  node_modules \
  src-tauri/target \
  artifacts/cargo-target \
  artifacts/toolchains \
  .tools \
  src-tauri/gen/android/app/build \
  src-tauri/gen/android/.gradle \
  src-tauri/gen/android/app/src/main/jniLibs \
  output/ui-audit \
  crypto/takt-mls/target
do
  candidate="$repo_root/$relative_path"
  case "$candidate/" in
    "$repo_root"/*) ;;
    *) printf 'Refusing to clean a path outside the repository: %s\n' "$candidate" >&2; exit 3 ;;
  esac
  if [ -L "$candidate" ]; then
    printf 'Refusing to clean a symbolic-link cache path: %s\n' "$candidate" >&2
    exit 3
  fi
  [ -d "$candidate" ] || continue
  resolved=$(CDPATH= cd -- "$candidate" && pwd -P)
  case "$resolved/" in
    "$repo_root"/*) ;;
    *) printf 'Refusing to clean a resolved path outside the repository: %s\n' "$resolved" >&2; exit 3 ;;
  esac
  size_kib=$(du -sk "$candidate" 2>/dev/null | awk '{print $1}') || size_kib=0
  size_kib=${size_kib:-0}
  total_kib=$((total_kib + size_kib))
  path_count=$((path_count + 1))
  if [ "$dry_run" -eq 1 ]; then
    printf 'Would remove %s (%s KiB)\n' "$relative_path" "$size_kib"
  else
    rm -rf -- "$candidate"
  fi
done

total_gib=$(awk -v kib="$total_kib" 'BEGIN { printf "%.2f", kib / 1048576 }')
if [ "$dry_run" -eq 1 ]; then
  printf 'Would remove %s cache directories (%s GiB). Application artifacts would be preserved.\n' "$path_count" "$total_gib"
else
  printf 'Removed %s cache directories (%s GiB). Application artifacts were preserved.\n' "$path_count" "$total_gib"
fi
