param(
    [string]$ReleaseGateReceipt = '',
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$BenchmarkRun
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $repoRoot "src-tauri"
$configuredVersion = (Get-Content -Raw -LiteralPath (Join-Path $tauriRoot 'tauri.conf.json') | ConvertFrom-Json).version
$validatedReleaseReceipt = $false
if (-not $ReleaseGateReceipt) {
    $candidate = Join-Path $repoRoot ('.build-temp\gate-' + [Guid]::NewGuid().ToString('N') + '.json')
    & node (Join-Path $repoRoot 'scripts\check-release.mjs') --receipt-if-clean $candidate
    if ($LASTEXITCODE -ne 0) { throw 'Release checks failed; Windows packaging stopped.' }
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $ReleaseGateReceipt = $candidate }
}
if ($ReleaseGateReceipt) {
    $receiptRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot '.build-temp'))
    $receiptPath = [IO.Path]::GetFullPath($ReleaseGateReceipt)
    if (-not $receiptPath.StartsWith($receiptRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Release gate receipt must be inside the repository .build-temp directory.'
    }
    if (-not (Test-Path -LiteralPath $receiptPath -PathType Leaf)) { throw 'Release gate receipt does not exist.' }
    $receipt = Get-Content -Raw -LiteralPath $receiptPath | ConvertFrom-Json
    $currentCommit = (& git -C $repoRoot rev-parse HEAD | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $currentCommit) { throw 'Could not resolve the current Git commit.' }
    $trackedStatus = (& git -C $repoRoot status --porcelain --untracked-files=no | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $trackedStatus) { throw 'Release gate receipt requires a clean tracked working tree.' }
    try {
        $passedAtValue = $receipt.passedAt
        if ($passedAtValue -is [DateTimeOffset]) { $passedAt = $passedAtValue }
        elseif ($passedAtValue -is [DateTime]) { $passedAt = [DateTimeOffset]$passedAtValue }
        else { $passedAt = [DateTimeOffset]::Parse([string]$passedAtValue, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) }
    }
    catch { throw 'Release gate receipt has an invalid timestamp.' }
    $receiptAge = [DateTimeOffset]::UtcNow - $passedAt.ToUniversalTime()
    if ($receipt.schema -ne 1 -or [string]$receipt.commit -ne $currentCommit -or [string]$receipt.version -ne $configuredVersion -or
        $receipt.nativeTests -ne $true -or
        $receiptAge.TotalMinutes -gt 60 -or $receiptAge.TotalMinutes -lt -5) {
        throw 'Release gate receipt is stale or does not match this clean commit and version.'
    }
    $validatedReleaseReceipt = $true
    $env:TAKT_VERIFIED_RELEASE_RECEIPT = $receiptPath
    Write-Host "Verified release gate receipt for $currentCommit."
}
& node (Join-Path $repoRoot 'scripts\build-native-client.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Native frontend preparation failed.' }
$cargoCommand = Get-Command cargo.exe -ErrorAction SilentlyContinue
if ($cargoCommand) {
    $cargoPath = $cargoCommand.Source
}
else {
    $cargoPath = Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe"
    if (-not (Test-Path -LiteralPath $cargoPath -PathType Leaf)) {
        throw "Cargo is not installed or is missing from PATH."
    }
}

$vcvars = $null
$vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
    $installationPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($installationPath) {
        $candidate = Join-Path ($installationPath | Select-Object -First 1) "VC\Auxiliary\Build\vcvars64.bat"
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $vcvars = $candidate
        }
    }
}

if (-not $vcvars) {
    $visualStudioRoot = Join-Path $env:ProgramFiles "Microsoft Visual Studio"
    $vcvars = Get-ChildItem -LiteralPath $visualStudioRoot -Filter "vcvars64.bat" -File -Recurse -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -ExpandProperty FullName -First 1
}
if (-not $vcvars) {
    throw "Microsoft Visual C++ x64 build tools are not installed."
}

$unsignedRelease = $env:TAKT_UNSIGNED_RELEASE -eq '1'
if ($unsignedRelease) {
    if ($env:TAURI_SIGNING_PRIVATE_KEY -or $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) { throw 'Unsigned build must not receive signing secrets.' }
    $publicKey = (Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'scripts/takt-updater.pub')).Trim()
}
else {
    $signingDirectory = Join-Path $env:LOCALAPPDATA 'Takt\signing'
    $privateKeyPath = Join-Path $signingDirectory 'takt-updater.key'
    $publicKeyPath = "$privateKeyPath.pub"
    $credentialPath = Join-Path $signingDirectory 'takt-updater-signing.xml'
    $providedPrivateKey = [Environment]::GetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY', 'Process')
    $providedPassword = [Environment]::GetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'Process')
    $providedPublicKey = [Environment]::GetEnvironmentVariable('TAKT_UPDATER_PUBLIC_KEY', 'Process')
    $providedSigning = @($providedPrivateKey, $providedPassword, $providedPublicKey) | Where-Object { $_ }
    if ($providedSigning.Count -gt 0 -and $providedSigning.Count -ne 3) {
        throw 'Provide all three desktop updater signing variables or none of them.'
    }
    if ($providedSigning.Count -eq 3) {
        $privateKey = $providedPrivateKey
        $signingPassword = $providedPassword
        $publicKey = $providedPublicKey.Trim()
    }
    else {
        foreach ($required in @($privateKeyPath, $publicKeyPath, $credentialPath)) {
            if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
                throw "Missing desktop updater signing material: $required. Run npm run app:updater:signing:init once."
            }
        }
        $credential = Import-Clixml -LiteralPath $credentialPath
        $signingPassword = $credential.GetNetworkCredential().Password
        $privateKey = $privateKeyPath
        $publicKey = (Get-Content -LiteralPath $publicKeyPath -Raw -Encoding UTF8).Trim()
    }
}
try {
    $decodedPublicKey = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($publicKey))
}
catch {
    throw 'The updater public key is not valid base64.'
}
if ($decodedPublicKey -notmatch '^untrusted comment: minisign public key:') {
    throw 'The updater public key has an unexpected Minisign payload.'
}
if (-not $unsignedRelease) {
    $env:TAURI_SIGNING_PRIVATE_KEY = $privateKey
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $signingPassword
}
$env:TAKT_UPDATER_PUBLIC_KEY = $publicKey
$buildTempDirectory = Join-Path $repoRoot '.build-temp'
$updaterConfigPath = Join-Path $buildTempDirectory "tauri-updater-$PID.json"
New-Item -ItemType Directory -Path $buildTempDirectory -Force | Out-Null
[ordered]@{
    bundle = @{ createUpdaterArtifacts = (-not $unsignedRelease) }
    plugins = [ordered]@{
        updater = [ordered]@{
            pubkey = $publicKey
        }
    }
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $updaterConfigPath -Encoding UTF8

$localTauriCli = Join-Path $repoRoot 'node_modules\.bin\tauri.cmd'
if (Test-Path -LiteralPath $localTauriCli -PathType Leaf) {
    $tauriCommand = "`"$localTauriCli`""
}
elseif (Get-Command cargo-tauri -ErrorAction SilentlyContinue) {
    $tauriCommand = "`"$cargoPath`" tauri"
}
else {
    throw 'Tauri CLI is missing. Run npm ci before building.'
}
$nativeCheck = if ($validatedReleaseReceipt) { '' } else { "set `"RUST_TEST_THREADS=1`" && `"$cargoPath`" test --manifest-path src-tauri/Cargo.toml --locked -q -- --test-threads=1 && " }
$command = "call `"$vcvars`" && $nativeCheck$tauriCommand build --bundles nsis --config `"$updaterConfigPath`""
Push-Location $repoRoot
try {
    & $env:ComSpec /d /c $command
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri Windows build failed with exit code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:TAKT_UPDATER_PUBLIC_KEY -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $updaterConfigPath -Force -ErrorAction SilentlyContinue
    $signingPassword = $null
}

$config = Get-Content -LiteralPath (Join-Path $tauriRoot "tauri.conf.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $config.version
$cargoTargetRoot = if ($env:CARGO_TARGET_DIR) {
    $configuredTarget = if ([IO.Path]::IsPathRooted($env:CARGO_TARGET_DIR)) { $env:CARGO_TARGET_DIR } else { Join-Path $repoRoot $env:CARGO_TARGET_DIR }
    [IO.Path]::GetFullPath($configuredTarget)
} else { Join-Path $tauriRoot 'target' }
$installerPath = Join-Path $cargoTargetRoot "release\bundle\nsis\$($config.productName)_$($version)_x64-setup.exe"
$installer = Get-Item -LiteralPath $installerPath -ErrorAction Stop
$installerSignaturePath = "$installerPath.sig"
if (-not $unsignedRelease -and -not (Test-Path -LiteralPath $installerSignaturePath -PathType Leaf)) {
    throw "Tauri did not produce the signed updater artifact $installerSignaturePath."
}
if ($installer.VersionInfo.FileVersion -ne $version) {
    throw "Installer metadata does not match requested version $version."
}
$appsDirectory = Join-Path $repoRoot $(if ($unsignedRelease) { "artifacts\unsigned" } else { "artifacts\apps" })
if ($BenchmarkRun) { $appsDirectory = Join-Path $repoRoot ".build-temp\bench-$BenchmarkRun\windows" }
New-Item -ItemType Directory -Path $appsDirectory -Force | Out-Null
$output = Join-Path $appsDirectory "Takt-$version-windows-x64-setup.exe"
Copy-Item -LiteralPath $installer.FullName -Destination $output -Force
$signatureOutput = "$output.sig"
if (-not $unsignedRelease) { Copy-Item -LiteralPath $installerSignaturePath -Destination $signatureOutput -Force }

$sha256 = [System.Security.Cryptography.SHA256]::Create()
$stream = [System.IO.File]::OpenRead($output)
try {
    $hash = [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace("-", "")
}
finally {
    $stream.Dispose()
    $sha256.Dispose()
}
Write-Host "Installer: $output"
if (-not $unsignedRelease) { Write-Host "Updater signature: $signatureOutput" }
Write-Host "SHA256: $hash"
Write-Host 'Preserved native compilation caches for the next Windows build.'
