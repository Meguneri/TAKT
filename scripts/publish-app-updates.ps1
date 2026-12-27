param(
    [string]$Target = 'root@151.243.181.177',
    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\takt_vps_codex_ed25519'),
    [string]$AppsDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'artifacts\apps'),
    [ValidatePattern('^[0-9a-f]{40}$')]
    [string]$ExpectedServerCommit
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version.' }
if ($Target -notmatch '^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$') { throw 'Invalid deployment target.' }
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) { throw 'Takt deployment key is missing.' }

function Get-Sha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $sha256.Dispose(); $stream.Dispose() }
}

$allowed = @(
    "Takt-$version-android-universal-release.apk",
    # The Windows downloads listing can see the EXE as soon as it is renamed.
    "Takt-$version-windows-x64-setup.exe.sig",
    "Takt-$version-windows-x64-setup.exe",
    "Takt-$version-macos-x64.dmg",
    "Takt-$version-macos-x64.app.tar.gz",
    "Takt-$version-macos-x64.app.tar.gz.sig",
    "Takt-$version-macos-arm64.dmg",
    "Takt-$version-macos-arm64.app.tar.gz",
    "Takt-$version-macos-arm64.app.tar.gz.sig"
)
$files = $allowed | ForEach-Object { Join-Path $AppsDirectory $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }
if (-not $files) { throw "No publishable $version packages exist in $AppsDirectory." }

if (Test-Path -LiteralPath (Join-Path $AppsDirectory 'review.json')) {
    & node (Join-Path $repoRoot 'scripts/release-offline.mjs') verify --dir $AppsDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Approved release manifest or artifacts failed verification.' }
}

foreach ($package in $files | Where-Object { $_ -match '\.(?:exe|app\.tar\.gz)$' }) {
    if (-not (Test-Path -LiteralPath "$package.sig" -PathType Leaf)) {
        throw "Signed desktop package is missing its detached signature: $package.sig"
    }
    & node (Join-Path $repoRoot 'scripts/release-offline.mjs') verify-file --file $package
    if ($LASTEXITCODE -ne 0) { throw "Updater signature verification failed: $package" }
}
foreach ($signature in $files | Where-Object { $_.EndsWith('.sig') }) {
    if (-not (Test-Path -LiteralPath $signature.Substring(0, $signature.Length - 4) -PathType Leaf)) {
        throw "Updater signature has no matching package: $signature"
    }
    $encoded = (Get-Content -LiteralPath $signature -Raw -Encoding ASCII).Trim()
    try { $decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) }
    catch { throw "Invalid base64 updater signature: $signature" }
    if ($decoded -notmatch '^untrusted comment: signature from') { throw "Invalid Minisign updater signature: $signature" }
}

$sshRoot = 'C:\Program Files\Git\usr\bin'
$ssh = Join-Path $sshRoot 'ssh.exe'
$scp = Join-Path $sshRoot 'scp.exe'
foreach ($tool in @($ssh, $scp)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Required SSH tool is missing: $tool" }
}

$deploymentId = [Guid]::NewGuid().ToString('N')
$records = foreach ($path in $files) {
    $item = Get-Item -LiteralPath $path
    if ($item.Length -le 0 -or $item.Length -gt 250MB) { throw "Package size is invalid: $($item.FullName)" }
    if ($item.Name.EndsWith('.apk') -and $item.Length -gt 150MB) {
        throw 'APK exceeds the installed Android updater limit (150 MiB). Nothing was uploaded.'
    }
    $hash = Get-Sha256 $item.FullName
    [PSCustomObject]@{ Path = $item.FullName; Name = $item.Name; Size = $item.Length; Hash = $hash; Remote = "/tmp/takt-$deploymentId-$($item.Name)" }
}

# During compressed transport the .xz and unpacked APK coexist in /tmp.
[long]$packageBytes = 0
[long]$transferBytes = 0
foreach ($record in $records) {
    $packageBytes += $record.Size
    $transferBytes += $record.Size
    if ($record.Name.EndsWith('.apk')) { $transferBytes += $record.Size }
}
& (Join-Path $PSScriptRoot 'measure-vps-storage.ps1') -Ssh $ssh -KeyPath $KeyPath -Target $Target -Mode apps -TransferBytes $transferBytes -PackageBytes $packageBytes

function Send-CompressedApk($record) {
    $python = Join-Path $repoRoot '.venv\Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { return $false }
    $transport = Join-Path $repoRoot ".build-temp\takt-$deploymentId.apk.xz"
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $transport) | Out-Null
    $created = $false
    try {
        & $python (Join-Path $repoRoot 'scripts\apk_transfer.py') $record.Path $transport $record.Hash | Out-Host
        if ($LASTEXITCODE -ne 0) { return $false }
        $created = $true
        $bytes = (Get-Item -LiteralPath $record.Path).Length
        $packed = (Get-Item -LiteralPath $transport).Length
        if ($packed -ge 0.85 * $bytes) { return $false }
        Write-Host "APK transport: $packed of $bytes bytes. Verifying the restored signed file on the VPS."
        & $scp -O -o BatchMode=yes -o ConnectTimeout=15 -i $KeyPath -o IdentitiesOnly=yes -q $transport "$Target`:$($record.Remote).xz" | Out-Host
        if ($LASTEXITCODE -ne 0) { return $false }
        # Limit disk and memory, never unpack ZIP entries or change the signed package.
        $unpack = @'
set -eCu
umask 077
ulimit -f __BLOCKS__
xz --decompress --stdout --memlimit-decompress=64MiB -- '__FILE__.xz' > '__FILE__'
test "$(sha256sum '__FILE__' | cut -d ' ' -f 1)" = '__HASH__'
'@.Replace('__FILE__', $record.Remote).Replace('__HASH__', $record.Hash).Replace('__BLOCKS__', [string][Math]::Ceiling($bytes / 1024))
        $command = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($unpack.Replace("`r`n", "`n")))
        & $ssh -T -o BatchMode=yes -o ConnectTimeout=15 -i $KeyPath -o IdentitiesOnly=yes $Target "printf '%s' '$command' | base64 -d | bash" | Out-Host
        return $LASTEXITCODE -eq 0
    }
    catch {
        Write-Warning "Compressed APK transport unavailable: $($_.Exception.Message)"
        return $false
    }
    finally {
        if ($created) { Remove-Item -LiteralPath $transport -Force }
    }
}

$published = $false
try {
    foreach ($record in $records) {
        if ($record.Name.EndsWith('.apk')) {
            if (Send-CompressedApk $record) { continue }
            Write-Warning 'Sending the original signed APK using SSH compression.'
        }
        & $scp -C -O -o BatchMode=yes -o ConnectTimeout=15 -i $KeyPath -o IdentitiesOnly=yes -q $record.Path "$Target`:$($record.Remote)"
        if ($LASTEXITCODE -ne 0) { throw "Could not upload $($record.Name)." }
    }
    $manifest = ($records | ForEach-Object { "$($_.Hash) $($_.Name) $($_.Remote)" }) -join "`n"
    $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($manifest))
    $remote = @'
set -euo pipefail
container=takt-messenger
manifest="$(printf '%s' '__MANIFEST__' | base64 -d)"
cleanup() {
  result=$?
  printf '%s\n' "$manifest" | while read -r hash name temporary; do
    rm -f -- "$temporary" "$temporary.xz"
    if [ "$result" -ne 0 ]; then
      docker exec -u 0 "$container" rm -f -- "/data/downloads/.${name}.__DEPLOYMENT_ID__.uploading" || true
    fi
  done
}
trap cleanup EXIT
expected_commit='__EXPECTED_SERVER_COMMIT__'
if [ -n "$expected_commit" ]; then
  active="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$container")"
  marker="$active/.takt-release-commit"
  if [ -f "$active/.takt-frontend-overlay" ]; then marker="$active/.takt-frontend-overlay"; fi
  test "$(cat "$marker")" = "$expected_commit"
  test "$(docker inspect -f '{{.State.Health.Status}}' "$container")" = healthy
fi
printf '%s\n' "$manifest" | while read -r expected name temporary; do
  test "$(sha256sum "$temporary" | awk '{print $1}')" = "$expected"
  staged="/data/downloads/.${name}.__DEPLOYMENT_ID__.uploading"
  docker cp "$temporary" "$container:$staged"
  test "$(docker exec -u 0 "$container" sha256sum "$staged" | awk '{print $1}')" = "$expected"
done
printf '%s\n' "$manifest" | while read -r expected name temporary; do
  staged="/data/downloads/.${name}.__DEPLOYMENT_ID__.uploading"
  # docker cp creates the staged file as root inside the bind-mounted directory,
  # while the application container itself runs as the unprivileged takt user.
  # Run only the atomic chmod/move step as root; the application remains
  # unprivileged and receives a read-only package afterwards.
  docker exec -u 0 "$container" sh -c 'set -eu; chmod 0644 "$1"; mv -f -- "$1" "/data/downloads/$2"' sh "$staged" "$name"
  test "$(docker exec "$container" sha256sum "/data/downloads/$name" | awk '{print $1}')" = "$expected"
done
'@.Replace('__MANIFEST__', $payload).Replace('__DEPLOYMENT_ID__', $deploymentId).Replace('__EXPECTED_SERVER_COMMIT__', $ExpectedServerCommit)
    # Git/PowerShell may preserve CRLF in a here-string on Windows. Bash must
    # receive LF regardless of this script's checkout line endings.
    $remote = $remote.Replace("`r`n", "`n")
    $remotePayload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remote))
    & $ssh -T -o BatchMode=yes -o ConnectTimeout=15 -i $KeyPath -o IdentitiesOnly=yes $Target "printf '%s' '$remotePayload' | base64 -d | bash"
    if ($LASTEXITCODE -ne 0) { throw 'Atomic package publication failed.' }
    $published = $true
}
finally {
    # On success the remote EXIT trap has already removed these exact files.
    if (-not $published) {
        $paths = ($records | ForEach-Object { "'$($_.Remote)' '$($_.Remote).xz'" }) -join ' '
        & $ssh -T -o BatchMode=yes -o ConnectTimeout=10 -i $KeyPath -o IdentitiesOnly=yes $Target "rm -f -- $paths" 2>$null | Out-Null
    }
}

Write-Host "Published Takt $version packages:"
$records | ForEach-Object { Write-Host "  $($_.Hash)  $($_.Name)" }
