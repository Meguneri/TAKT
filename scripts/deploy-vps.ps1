param(
    [ValidatePattern('^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$')]
    [string]$Target = 'root@151.243.181.177',

    [string]$Commit = 'HEAD',

    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\takt_vps_codex_ed25519'),

    [string]$StatusPath = (Join-Path $env:TEMP 'takt-deploy-last.log'),

    [switch]$SkipRetention,

    [switch]$ApplyRetention,

    [ValidatePattern('^[0-9a-f]{40}$')]
    [string]$OverlayFrom,

    [switch]$PublishNativeApps
)

$ErrorActionPreference = 'Stop'
if ($SkipRetention -and $ApplyRetention) { throw 'Choose only one retention policy' }
if (-not $ApplyRetention) { $SkipRetention = $true }

$gitSshRoot = 'C:\Program Files\Git\usr\bin'
$addPath = Join-Path $gitSshRoot 'ssh-add.exe'
$sshPath = Join-Path $gitSshRoot 'ssh.exe'
$scpPath = Join-Path $gitSshRoot 'scp.exe'
$keyPath = $KeyPath
$agentStatePath = Join-Path $env:TEMP 'takt-ssh-agent.json'
$repoRoot = Split-Path -Parent $PSScriptRoot

$resolvedCommit = (& git -C $repoRoot rev-parse "$Commit^{commit}").Trim()
if ($LASTEXITCODE -ne 0 -or $resolvedCommit -notmatch '^[0-9a-f]{40}$') {
    throw 'Requested deployment commit is unavailable locally'
}
$Commit = $resolvedCommit
if ($OverlayFrom) {
    & git -C $repoRoot merge-base --is-ancestor $OverlayFrom $Commit
    if ($LASTEXITCODE -ne 0) { throw 'The overlay source must be an ancestor of the requested commit.' }
}

if (-not (Test-Path -LiteralPath $keyPath)) { throw 'Takt deployment key is missing' }

$agentReady = $false
if (Test-Path -LiteralPath $agentStatePath) {
    try {
        $agentState = Get-Content -Raw -LiteralPath $agentStatePath | ConvertFrom-Json
        $env:SSH_AUTH_SOCK = $agentState.socket
        $env:SSH_AGENT_PID = [string]$agentState.pid
        $previousErrorActionPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & $addPath -l 2>$null | Out-Null
        $agentReady = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $previousErrorActionPreference
    }
    catch {
        $agentReady = $false
    }
}

if (-not $agentReady) {
    # An existing key can authenticate without an agent. Probe it without prompting
    # or changing authorized_keys, SSH settings, or server permissions.
    & $sshPath -T -o BatchMode=yes -o ConnectTimeout=15 -i $keyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey $Target true
    if ($LASTEXITCODE -ne 0) { throw 'Existing SSH credentials are unavailable; server access is never modified by this script.' }
}

$remoteScript = @'
set -euo pipefail
trap 'printf "TAKT_DEPLOY_ERROR line=%s\n" "$LINENO" >&2' ERR

container=takt-messenger
expected_commit='__COMMIT__'
archive_path='__REMOTE_ARCHIVE__'
overlay_from='__OVERLAY_FROM__'
trap 'rm -f -- "$archive_path"' EXIT

current="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$container")"
project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container")"
test -n "$current"
test -n "$project"
test -f "$current/docker-compose.vps.yml"
printf 'TAKT_DEPLOY_STEP current-release-found path=%s\n' "$current"

release_parent="$(dirname -- "$current")"
release="$(mktemp -d "$release_parent/__SHORT_COMMIT__-release-XXXXXXXX")"
if [ -f "$current/.takt-backend-overlay-base" ]; then
  if [ -z "$overlay_from" ] || [ "$(cat "$current/.takt-frontend-overlay")" != "$overlay_from" ]; then
    printf 'Active backend overlay requires its exact deployed source as -OverlayFrom\n' >&2
    exit 1
  fi
  cp -a "$current/." "$release/"
  (cd "$release" && git apply --ignore-space-change --check -- "$archive_path" &&
    git apply --ignore-space-change -- "$archive_path")
  printf '%s\n' "$expected_commit" > "$release/.takt-frontend-overlay"
else
  test -z "$overlay_from"
  tar -xf "$archive_path" -C "$release"
  printf '%s\n' "$expected_commit" > "$release/.takt-release-commit"
fi
test -f "$release/docker-compose.vps.yml"
check_configuration() {
  printf '%s' '__ENV_HELPER__' | base64 -d | python3 -I - "$1" "$current" "$release" "$project"
}
check_configuration stage
printf 'TAKT_DEPLOY_STEP source-ready\n'

# Check space available to the application user (not ext4's root reserve).
# Refuse before creating another backup or replacing a healthy container.
check_space() {
  docker exec -i "$container" python - "$1" <<'PY'
import os, sys
from pathlib import Path
stage = sys.argv[1]
if stage not in ('before-backup', 'before-switch'):
    raise SystemExit('Unknown capacity check stage')
MIB = 1024**2
db_bytes = Path('/data/takt.sqlite3').stat().st_size
try:
    db_bytes += Path('/data/takt.sqlite3-wal').stat().st_size
except FileNotFoundError:
    pass
# Match vps_storage.capacity even if the image build consumed extra space.
required = (4096 + 512) * MIB + 2 * db_bytes
if stage == 'before-backup':
    count = payload = 0
    for item in Path('/data/uploads').rglob('*'):
        if item.is_file():
            count += 1
            payload += item.stat().st_size
    required += db_bytes + payload + (payload + db_bytes) // 100 + count * 4096 + 64 * MIB
stats = os.statvfs('/data')
available = stats.f_bavail * stats.f_frsize
print(f'TAKT_DEPLOY_SPACE stage={stage} available={available} required={required}', flush=True)
if available <= required:
    raise SystemExit('Insufficient disk space; existing application remains running. No files deleted.')
PY
}
check_space before-backup

schema_before="$(docker exec "$container" python -c 'import sqlite3; print(sqlite3.connect("file:/data/takt.sqlite3?mode=ro", uri=True).execute("PRAGMA user_version").fetchone()[0])')"
backup_path="/data/backups/pre-deploy-__SHORT_COMMIT__-$(date -u +%Y%m%dT%H%M%SZ).takt-backup.zip"
docker exec "$container" python scripts/takt-data.py backup --database /data/takt.sqlite3 --uploads /data/uploads --output "$backup_path"
# backup verifies every digest and SQLite integrity before its atomic rename.
printf 'TAKT_DEPLOY_STEP backup-verified schema=%s path=%s\n' "$schema_before" "$backup_path"

cd "$release"
docker compose -p "$project" -f docker-compose.vps.yml config -q
docker compose -p "$project" -f docker-compose.vps.yml build
check_space before-switch
check_configuration check
predecessor=''
if [ -z "$overlay_from" ] && [ -f "$current/.takt-api-209.json" ] && [ -f "$release/scripts/vps_release_history.py" ]; then
  if ! predecessor="$(python3 -IB "$release/scripts/vps_release_history.py" --capture)"; then
    predecessor=''
    printf 'TAKT_DEPLOY_STEP previous-preserved-unconfirmed\n' >&2
  fi
fi
docker compose -p "$project" -f docker-compose.vps.yml up -d --no-build

health=starting
attempt=0
while [ "$attempt" -lt 24 ]; do
  health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container")"
  [ "$health" = healthy ] && break
  [ "$health" = exited ] && break
  [ "$health" = dead ] && break
  attempt=$((attempt + 1))
  sleep 3
done

if [ "$health" != healthy ]; then
  schema_after="$(docker exec "$container" python -c 'import sqlite3; print(sqlite3.connect("file:/data/takt.sqlite3?mode=ro", uri=True).execute("PRAGMA user_version").fetchone()[0])' 2>/dev/null || printf unknown)"
  if [ "$schema_after" != "$schema_before" ]; then
    printf 'New release failed health check (%s); automatic code rollback blocked because schema changed (%s -> %s). Verified backup: %s\n' "$health" "$schema_before" "$schema_after" "$backup_path" >&2
    exit 1
  fi
  printf 'New release failed health check (%s); rolling back\n' "$health" >&2
  cd "$current"
  docker compose -p "$project" -f docker-compose.vps.yml up -d --build
  exit 1
fi

# The code switch already succeeded. Missing evidence must never trigger a
# reverse migration or allow deletion of an unconfirmed predecessor.
if [ -n "$predecessor" ]; then
  if ! python3 -IB "$release/scripts/vps_release_history.py" --record "$predecessor" --commit "$expected_commit"; then
    printf 'TAKT_DEPLOY_STEP previous-preserved-unconfirmed\n' >&2
  fi
fi
deployment_root="$(dirname -- "$release_parent")"
ln -sfn "$release" "$deployment_root/current"

protect=()
if [ -f "$release/scripts/vps_release_history.py" ]; then
  protect=(--previous-release "$current")
fi
# Keep bounded recovery points only after a verified backup and healthy switch.
# This policy never touches dependencies, build caches or user attachments.
if [ '__SKIP_RETENTION__' = '1' ]; then
  printf 'TAKT_DEPLOY_STEP retention-skipped\n'
else
data_root="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' "$container")"
test -n "$data_root"
python3 "$release/scripts/vps-retention.py" --data-root "$data_root" --release-root "$release_parent" --current-release "$release" "${protect[@]}" > "$release/retention-plan.json"
retention_sha="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sha256"])' "$release/retention-plan.json")"
python3 "$release/scripts/vps-retention.py" --data-root "$data_root" --release-root "$release_parent" --current-release "$release" "${protect[@]}" --apply-plan "$retention_sha" > "$release/retention-result.json"
printf 'TAKT_DEPLOY_STEP retention-applied\n'
fi

printf 'TAKT_DEPLOY_OK health=%s commit=%.12s release=%s\n' \
  "$health" "$expected_commit" "$release"
'@

$deploymentId = [Guid]::NewGuid().ToString('N')
$shortCommit = $Commit.Substring(0, 7)
$localArchive = Join-Path $env:TEMP "takt-source-$shortCommit-$deploymentId.tar.gz"
$remoteArchive = "/tmp/takt-source-$shortCommit-$deploymentId.tar.gz"

$envHelper = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'vps_env.py')))
$remoteScript = $remoteScript.Replace('__ENV_HELPER__', $envHelper)
$remoteScript = $remoteScript.Replace('__COMMIT__', $Commit)
$remoteScript = $remoteScript.Replace('__SHORT_COMMIT__', $shortCommit)
$remoteScript = $remoteScript.Replace('__REMOTE_ARCHIVE__', $remoteArchive)
$remoteScript = $remoteScript.Replace('__OVERLAY_FROM__', $OverlayFrom)
$remoteScript = $remoteScript.Replace('__SKIP_RETENTION__', $(if ($SkipRetention) { '1' } else { '0' }))
$sourceBytes = [Text.Encoding]::UTF8.GetBytes($remoteScript.Replace("`r`n", "`n"))
$compressedStream = New-Object IO.MemoryStream
$gzipStream = New-Object IO.Compression.GZipStream($compressedStream, [IO.Compression.CompressionMode]::Compress)
$gzipStream.Write($sourceBytes, 0, $sourceBytes.Length)
$gzipStream.Dispose()
$payload = [Convert]::ToBase64String($compressedStream.ToArray())
$compressedStream.Dispose()
$remoteCommand = "printf '%s' '$payload' | base64 -d | gzip -d | bash"

$sshExitCode = 1
try {
    $serverSourcePaths = @(& git -C $repoRoot show "${Commit}:scripts/vps-source-paths.txt")
    if ($LASTEXITCODE -ne 0 -or -not $serverSourcePaths.Count) { throw 'Server source manifest is missing in the deployment commit' }
    if ($OverlayFrom) {
        & git -C $repoRoot diff --binary "--output=$localArchive" $OverlayFrom $Commit -- @serverSourcePaths
    } else {
        & git -C $repoRoot archive --format=tar.gz "--output=$localArchive" $Commit -- @serverSourcePaths
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the deployment commit' }

    [long]$expandedBytes = 0
    $entries = @(& git -C $repoRoot ls-tree -r -l $Commit -- @serverSourcePaths)
    if ($LASTEXITCODE -ne 0 -or -not $entries.Count) { throw 'Could not measure the deployment commit' }
    foreach ($entry in $entries) {
        if ($entry -notmatch '^100[0-7]{3} blob [0-9a-f]+ +([0-9]+)\t') { throw 'Unexpected deployment file type' }
        $expandedBytes += [long]$Matches[1] + 4096
    }
    $schemaLine = @(& git -C $repoRoot show "${Commit}:app.py" | Where-Object { $_ -match '^DATABASE_SCHEMA_VERSION = [0-9]+$' })
    if ($LASTEXITCODE -ne 0 -or $schemaLine.Count -ne 1) { throw 'Could not determine the target database schema' }
    $targetSchema = [int]($schemaLine[0].Split('=')[1].Trim())
    $archiveBytes = (Get-Item -LiteralPath $localArchive).Length
    & (Join-Path $PSScriptRoot 'measure-vps-storage.ps1') -Ssh $sshPath -KeyPath $keyPath -Target $Target -Mode server -TransferBytes $archiveBytes -SourceBytes $expandedBytes -TargetSchema $targetSchema

    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $scpPath -O -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -i $keyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -q $localArchive "${Target}:$remoteArchive"
    $scpExitCode = $LASTEXITCODE
    if ($scpExitCode -ne 0) { throw 'Could not upload the deployment archive' }

    & $sshPath -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -i $keyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey $Target $remoteCommand 2>&1 | Tee-Object -FilePath $StatusPath
    $sshExitCode = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorActionPreference
}
finally {
    if (Test-Path -LiteralPath $localArchive) {
        Remove-Item -LiteralPath $localArchive -Force
    }
}
if ($sshExitCode -ne 0) { exit $sshExitCode }
if ($PublishNativeApps) {
    & (Join-Path $PSScriptRoot 'publish-app-updates.ps1') -Target $Target -KeyPath $KeyPath -ExpectedServerCommit $Commit
}

