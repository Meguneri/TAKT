param(
    [ValidatePattern('^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$')]
    [string]$Target = 'root@151.243.181.177',

    [string]$Commit = 'HEAD',

    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\takt_vps_codex_ed25519'),

    [string]$StatusPath = (Join-Path $env:TEMP 'takt-deploy-last.log')
)

$ErrorActionPreference = 'Stop'

$gitSshRoot = 'C:\Program Files\Git\usr\bin'
$agentPath = Join-Path $gitSshRoot 'ssh-agent.exe'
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
    $agentOutput = & $agentPath -s
    $socketMatch = [regex]::Match(($agentOutput -join "`n"), 'SSH_AUTH_SOCK=([^;]+)')
    $pidMatch = [regex]::Match(($agentOutput -join "`n"), 'SSH_AGENT_PID=([0-9]+)')
    if (-not $socketMatch.Success -or -not $pidMatch.Success) { throw 'Could not start the SSH agent' }
    $env:SSH_AUTH_SOCK = $socketMatch.Groups[1].Value
    $env:SSH_AGENT_PID = $pidMatch.Groups[1].Value
    [pscustomobject]@{
        socket = $env:SSH_AUTH_SOCK
        pid = [int]$env:SSH_AGENT_PID
    } | ConvertTo-Json | Set-Content -LiteralPath $agentStatePath -Encoding ASCII

    Write-Host 'Enter the passphrase for the local Takt deployment key.'
    & $addPath $keyPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not load the Takt deployment key' }
}

# This public key contains no secret. Installing it during the same authenticated
# connection makes later deployments independent from the VPS account password.
$deployPublicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJuTd0Yf+O4WgMdEpLCCDjYRCzgz56UKhLi1mtyFF6vf codex-takt-deploy'

$remoteScript = @'
set -euo pipefail
trap 'printf "TAKT_DEPLOY_ERROR line=%s\n" "$LINENO" >&2' ERR

container=takt-messenger
expected_commit='__COMMIT__'
deploy_public_key='__DEPLOY_PUBLIC_KEY__'
archive_path='__REMOTE_ARCHIVE__'
trap 'rm -f -- "$archive_path"' EXIT

# Repair the key installation first. StrictModes rejects permissive ownership or
# modes, so set all of them explicitly instead of relying on the current state.
install -d -o root -g root -m 700 /root/.ssh
touch /root/.ssh/authorized_keys
chown root:root /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
grep -qxF "$deploy_public_key" /root/.ssh/authorized_keys || printf '%s\n' "$deploy_public_key" >> /root/.ssh/authorized_keys
printf 'TAKT_DEPLOY_STEP key-installed\n'

current="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$container")"
project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$container")"
test -n "$current"
test -n "$project"
env_source="$current"
if [ ! -f "$env_source/.env" ]; then
  env_source="$(find /opt/takt /srv /root -maxdepth 6 \( -type f -o -type l \) -name .env -printf '%T@ %h\n' 2>/dev/null | sort -nr | head -n1 | cut -d' ' -f2-)"
fi
test -f "$current/docker-compose.vps.yml"
printf 'TAKT_DEPLOY_STEP current-release-found path=%s\n' "$current"

release_parent="$(dirname -- "$current")"
release="$(mktemp -d "$release_parent/__SHORT_COMMIT__-release-XXXXXXXX")"
tar -xf "$archive_path" -C "$release"
test -f "$release/docker-compose.vps.yml"
printf '%s\n' "$expected_commit" > "$release/.takt-release-commit"
if [ -n "$env_source" ] && [ -f "$env_source/.env" ]; then
  install -m 600 "$env_source/.env" "$release/.env"
  env_strategy=existing-file
else
  umask 077
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container" |
    while IFS= read -r item; do
      case "$item" in
        TAKT_SECRET_KEY=*|GIPHY_API_KEY=*|TAKT_ALERT_WEBHOOK_URL=*|TAKT_ALERT_WEBHOOK_TOKEN=*|TAKT_PRIVATE_DOWNLOAD_TOKEN_HASH=*|TAKT_VAPID_PUBLIC_KEY=*|TAKT_VAPID_PRIVATE_KEY=*|TAKT_VAPID_SUBJECT=*|TAKT_FCM_SERVICE_ACCOUNT_B64=*)
          printf '%s\n' "$item"
          ;;
      esac
    done > "$release/.env"
  grep -q '^TAKT_SECRET_KEY=.' "$release/.env"
  for optional_name in GIPHY_API_KEY TAKT_ALERT_WEBHOOK_URL TAKT_ALERT_WEBHOOK_TOKEN TAKT_PRIVATE_DOWNLOAD_TOKEN_HASH TAKT_VAPID_PUBLIC_KEY TAKT_VAPID_PRIVATE_KEY TAKT_VAPID_SUBJECT TAKT_FCM_SERVICE_ACCOUNT_B64; do
    grep -q "^${optional_name}=" "$release/.env" || printf '%s=\n' "$optional_name" >> "$release/.env"
  done
  env_strategy=running-container
fi
printf 'TAKT_DEPLOY_STEP source-ready env=%s\n' "$env_strategy"

cd "$release"
docker compose -p "$project" -f docker-compose.vps.yml config -q
docker compose -p "$project" -f docker-compose.vps.yml up -d --build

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
  printf 'New release failed health check (%s); rolling back\n' "$health" >&2
  cd "$current"
  docker compose -p "$project" -f docker-compose.vps.yml up -d --build
  exit 1
fi

deployment_root="$(dirname -- "$release_parent")"
ln -sfn "$release" "$deployment_root/current"

printf 'TAKT_DEPLOY_OK health=%s commit=%.12s release=%s\n' \
  "$health" "$expected_commit" "$release"
'@

$deploymentId = [Guid]::NewGuid().ToString('N')
$shortCommit = $Commit.Substring(0, 7)
$localArchive = Join-Path $env:TEMP "takt-source-$shortCommit-$deploymentId.tar"
$remoteArchive = "/tmp/takt-source-$shortCommit-$deploymentId.tar"

$remoteScript = $remoteScript.Replace('__COMMIT__', $Commit)
$remoteScript = $remoteScript.Replace('__SHORT_COMMIT__', $shortCommit)
$remoteScript = $remoteScript.Replace('__DEPLOY_PUBLIC_KEY__', $deployPublicKey)
$remoteScript = $remoteScript.Replace('__REMOTE_ARCHIVE__', $remoteArchive)
$sourceBytes = [Text.Encoding]::UTF8.GetBytes($remoteScript)
$compressedStream = New-Object IO.MemoryStream
$gzipStream = New-Object IO.Compression.GZipStream($compressedStream, [IO.Compression.CompressionMode]::Compress)
$gzipStream.Write($sourceBytes, 0, $sourceBytes.Length)
$gzipStream.Dispose()
$payload = [Convert]::ToBase64String($compressedStream.ToArray())
$compressedStream.Dispose()
$remoteCommand = "printf '%s' '$payload' | base64 -d | gzip -d | bash"

$sshExitCode = 1
try {
    & git -C $repoRoot archive --format=tar "--output=$localArchive" $Commit
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the deployment commit' }

    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $scpPath -i $keyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -q $localArchive "${Target}:$remoteArchive"
    $scpExitCode = $LASTEXITCODE
    if ($scpExitCode -ne 0) { throw 'Could not upload the deployment archive' }

    & $sshPath -T -i $keyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey $Target $remoteCommand 2>&1 | Tee-Object -FilePath $StatusPath
    $sshExitCode = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorActionPreference
}
finally {
    if (Test-Path -LiteralPath $localArchive) {
        Remove-Item -LiteralPath $localArchive -Force
    }
}
exit $sshExitCode
