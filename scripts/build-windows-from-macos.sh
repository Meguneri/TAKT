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

version=$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json', 'utf8')).version")
review_dir="artifacts/review/windows-$run_id"
node scripts/release-offline.mjs prepare --run "$run_id" --commit "$commit" --platform windows --version "$version" --out "$review_dir"
printf 'Unsigned Windows build prepared in %s. Review it before the separate signing step.\n' "$review_dir"
