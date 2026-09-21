#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$repo_root"
command -v gh >/dev/null 2>&1 || { echo 'Install GitHub CLI: brew install gh' >&2; exit 1; }
gh auth status >/dev/null
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo 'Commit tracked changes before a Windows release build.' >&2; exit 1; }
commit=$(git rev-parse HEAD)
git fetch origin development
[ "$commit" = "$(git rev-parse origin/development)" ] || { echo 'Push the exact release commit to origin/development first.' >&2; exit 1; }

started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run build-windows.yml --ref development -f ref="$commit"
run_id=''
for _ in $(seq 1 30); do
  run_id=$(gh run list --workflow build-windows.yml --branch development --event workflow_dispatch --limit 20 \
    --json databaseId,headSha,createdAt --jq ".[] | select(.headSha == \"$commit\" and .createdAt >= \"$started\") | .databaseId" | head -n 1)
  [ -n "$run_id" ] && break
  sleep 2
done
[ -n "$run_id" ] || { echo 'GitHub Windows build did not appear in time.' >&2; exit 1; }
gh run watch "$run_id" --exit-status

temporary=$(mktemp -d "${TMPDIR:-/tmp}/takt-windows-artifact.XXXXXX")
trap 'rm -rf -- "$temporary"' EXIT
gh run download "$run_id" --name "takt-windows-$commit" --dir "$temporary"
version=$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")
mkdir -p artifacts/apps
for suffix in windows-x64-setup.exe windows-x64-setup.exe.sig; do
  source_file="$temporary/Takt-$version-$suffix"
  [ -f "$source_file" ] || { echo "Windows artifact is missing: $source_file" >&2; exit 1; }
  cp "$source_file" "artifacts/apps/Takt-$version-$suffix"
done
shasum -a 256 "artifacts/apps/Takt-$version-windows-x64-setup.exe" "artifacts/apps/Takt-$version-windows-x64-setup.exe.sig"
printf 'Windows %s was compiled on a Windows runner and downloaded to artifacts/apps/.\n' "$version"
