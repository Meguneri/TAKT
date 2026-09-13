param(
    [string]$SigningDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\signing'),
    [string]$ReleaseGateReceipt = ''
)

$ErrorActionPreference = 'Stop'

function Use-UserEnvironmentVariable([string]$Name) {
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if (-not $value) {
        $value = [Environment]::GetEnvironmentVariable($Name, 'User')
        if ($value) { [Environment]::SetEnvironmentVariable($Name, $value, 'Process') }
    }
    return $value
}

function Get-Sha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '')
    }
    finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $repoRoot 'src-tauri'
$androidRoot = Join-Path $tauriRoot 'gen\android'
$appsDirectory = Join-Path $repoRoot 'artifacts\apps'
$buildCacheRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Takt\build-cache'))
$androidCargoCache = [IO.Path]::GetFullPath((Join-Path $buildCacheRoot 'android-cargo-target'))
$androidCargoCacheMaxBytes = 16GB
$androidCargoCacheMaxAge = [TimeSpan]::FromDays(14)
$previousCargoTargetDirectory = [Environment]::GetEnvironmentVariable('CARGO_TARGET_DIR', 'Process')
$sdkRoot = Use-UserEnvironmentVariable 'ANDROID_HOME'
$javaHome = Use-UserEnvironmentVariable 'JAVA_HOME'
$ndkHome = Use-UserEnvironmentVariable 'NDK_HOME'
$configuredVersion = (Get-Content -Raw -LiteralPath (Join-Path $tauriRoot 'tauri.conf.json') | ConvertFrom-Json).version

if (-not $sdkRoot -or -not (Test-Path -LiteralPath $sdkRoot -PathType Container)) {
    throw 'ANDROID_HOME does not point to an installed Android SDK.'
}
if (-not $javaHome -or -not (Test-Path -LiteralPath (Join-Path $javaHome 'bin\java.exe') -PathType Leaf)) {
    throw 'JAVA_HOME does not point to a JDK installation.'
}
if (-not $ndkHome -or -not (Test-Path -LiteralPath $ndkHome -PathType Container)) {
    throw 'NDK_HOME does not point to an Android NDK installation.'
}

$cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
if (-not (Test-Path -LiteralPath $cargo -PathType Leaf)) { throw 'Cargo is not installed.' }
$env:Path = "$(Split-Path -Parent $cargo);$(Join-Path $javaHome 'bin');$env:Path"

$keyStorePath = Join-Path $SigningDirectory 'takt-android-release.p12'
$credentialPath = Join-Path $SigningDirectory 'takt-android-signing.xml'
$metadataPath = Join-Path $SigningDirectory 'takt-android-signing.json'
foreach ($required in @($keyStorePath, $metadataPath)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Missing signing material: $required. Run npm run app:android:signing:init once."
    }
}

$metadata = Get-Content -Raw -LiteralPath $metadataPath | ConvertFrom-Json
$alias = [string]$metadata.alias
$password = [Environment]::GetEnvironmentVariable('TAKT_ANDROID_KEY_PASSWORD', 'Process')
if (-not $password) {
    if (-not (Test-Path -LiteralPath $credentialPath -PathType Leaf)) {
        throw "Missing signing material: $credentialPath. Run npm run app:android:signing:init once."
    }
    $credential = Import-Clixml -LiteralPath $credentialPath
    $alias = $credential.UserName
    $password = $credential.GetNetworkCredential().Password
}
if (-not $alias -or -not $password) { throw 'Could not unlock the local Android signing credential.' }
$env:TAKT_ANDROID_KEY_PASSWORD = $password

$targets = @(
    @{ Tauri = 'aarch64'; Rust = 'aarch64-linux-android'; Abi = 'arm64-v8a' },
    @{ Tauri = 'armv7'; Rust = 'armv7-linux-androideabi'; Abi = 'armeabi-v7a' },
    @{ Tauri = 'i686'; Rust = 'i686-linux-android'; Abi = 'x86' },
    @{ Tauri = 'x86_64'; Rust = 'x86_64-linux-android'; Abi = 'x86_64' }
)

$firebaseConfigSource = Join-Path $env:LOCALAPPDATA 'Takt\firebase\google-services.json'
$firebaseConfigTarget = Join-Path $androidRoot 'app\google-services.json'
$stagedFirebaseConfig = $false
if (-not (Test-Path -LiteralPath $firebaseConfigTarget -PathType Leaf)) {
    if (-not (Test-Path -LiteralPath $firebaseConfigSource -PathType Leaf)) {
        throw "Missing Firebase Android config: $firebaseConfigSource. Run scripts/initialize-firebase.ps1 first."
    }
    Copy-Item -LiteralPath $firebaseConfigSource -Destination $firebaseConfigTarget -Force
    $stagedFirebaseConfig = $true
}

function Get-DirectorySize([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return 0L }
    return [int64]((Get-ChildItem -LiteralPath $Path -File -Force -Recurse -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum)
}

function Initialize-AndroidCargoCache {
    $cachePrefix = $buildCacheRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not ($androidCargoCache + [IO.Path]::DirectorySeparatorChar).StartsWith($cachePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing Android cache outside the dedicated build-cache root: $androidCargoCache"
    }
    if (Test-Path -LiteralPath $androidCargoCache) {
        $cacheItem = Get-Item -LiteralPath $androidCargoCache -Force
        if ($cacheItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing a reparse-point Android build cache: $androidCargoCache"
        }
        $cacheBytes = Get-DirectorySize $androidCargoCache
        $cacheAge = [DateTime]::UtcNow - $cacheItem.LastWriteTimeUtc
        if ($cacheBytes -gt $androidCargoCacheMaxBytes -or $cacheAge -gt $androidCargoCacheMaxAge) {
            Remove-Item -LiteralPath $androidCargoCache -Recurse -Force
            Write-Host ('Pruned stale/oversized Android dependency cache ({0:N2} GiB).' -f ($cacheBytes / 1GB))
        }
    }
    New-Item -ItemType Directory -Path $androidCargoCache -Force | Out-Null
    $env:CARGO_TARGET_DIR = $androidCargoCache
    Write-Host "Using bounded Android dependency cache: $androidCargoCache"
}

try {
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
        try { $passedAt = [DateTimeOffset]::Parse([string]$receipt.passedAt) }
        catch { throw 'Release gate receipt has an invalid timestamp.' }
        $receiptAge = [DateTimeOffset]::UtcNow - $passedAt.ToUniversalTime()
        if ($receipt.schema -ne 1 -or [string]$receipt.commit -ne $currentCommit -or [string]$receipt.version -ne $configuredVersion -or
            $receiptAge.TotalMinutes -gt 60 -or $receiptAge.TotalMinutes -lt -5) {
            throw 'Release gate receipt is stale or does not match this clean commit and version.'
        }
        Write-Host "Verified release gate receipt for $currentCommit."
    }
    else {
        & node (Join-Path $repoRoot 'scripts\check-release.mjs')
        if ($LASTEXITCODE -ne 0) { throw 'Release checks failed; Android packaging stopped.' }
    }
    & node (Join-Path $repoRoot 'scripts\build-native-client.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Native frontend preparation failed.' }
    Initialize-AndroidCargoCache
    & $cargo test --manifest-path (Join-Path $tauriRoot 'Cargo.toml') --locked -q
    if ($LASTEXITCODE -ne 0) { throw 'Native regression checks failed; Android packaging stopped.' }
    foreach ($target in $targets) {
        Write-Host "Building native library for $($target.Abi)..."
        $savedErrorActionPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $nativeOutput = & $cargo tauri android build --apk --target $target.Tauri --ci 2>&1
            $nativeExit = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $savedErrorActionPreference
        }
        $nativeOutput | ForEach-Object { Write-Host $_ }
        $nativeText = $nativeOutput | Out-String
        if ($nativeExit -ne 0 -and $nativeText -notmatch 'Creation symbolic link is not allowed') {
            throw "Tauri compilation for $($target.Tauri) failed with exit code $nativeExit."
        }

        $nativeLibrary = Join-Path $androidCargoCache "$($target.Rust)\release\libtakt_lib.so"
        if (-not (Test-Path -LiteralPath $nativeLibrary -PathType Leaf)) {
            throw "Tauri did not produce $nativeLibrary."
        }
        $jniDirectory = Join-Path $androidRoot "app\src\main\jniLibs\$($target.Abi)"
        New-Item -ItemType Directory -Path $jniDirectory -Force | Out-Null
        Copy-Item -LiteralPath $nativeLibrary -Destination (Join-Path $jniDirectory 'libtakt_lib.so') -Force
    }

    Push-Location $androidRoot
    try {
        & '.\gradlew.bat' --no-daemon testUniversalReleaseUnitTest assembleUniversalRelease bundleUniversalRelease -x rustBuildUniversalRelease
        if ($LASTEXITCODE -ne 0) { throw "Gradle packaging failed with exit code $LASTEXITCODE." }
    }
    finally {
        Pop-Location
    }

    $unsignedApk = Join-Path $androidRoot 'app\build\outputs\apk\universal\release\app-universal-release-unsigned.apk'
    $unsignedAab = Join-Path $androidRoot 'app\build\outputs\bundle\universalRelease\app-universal-release.aab'
    foreach ($package in @($unsignedApk, $unsignedAab)) {
        if (-not (Test-Path -LiteralPath $package -PathType Leaf)) { throw "Gradle did not produce $package." }
    }

    $buildTools = Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'build-tools') -Directory |
        Where-Object { $_.Name -match '^\d+(\.\d+)+$' } |
        Sort-Object { [version]$_.Name } -Descending |
        Select-Object -First 1
    if (-not $buildTools) { throw 'Android Build Tools are not installed.' }

    New-Item -ItemType Directory -Path $appsDirectory -Force | Out-Null
    $version = $configuredVersion
    $alignedApk = Join-Path $androidRoot 'app\build\outputs\apk\universal\release\app-universal-release-aligned.apk'
    $signedApk = Join-Path $appsDirectory "Takt-$version-android-universal-release.apk"
    $signedAab = Join-Path $appsDirectory "Takt-$version-android-universal-release.aab"

    & (Join-Path $buildTools.FullName 'zipalign.exe') -p -f 4 $unsignedApk $alignedApk
    if ($LASTEXITCODE -ne 0) { throw "zipalign failed with exit code $LASTEXITCODE." }
    & (Join-Path $buildTools.FullName 'apksigner.bat') sign `
        --ks $keyStorePath `
        --ks-key-alias $alias `
        --ks-pass env:TAKT_ANDROID_KEY_PASSWORD `
        --key-pass env:TAKT_ANDROID_KEY_PASSWORD `
        --out $signedApk `
        $alignedApk
    if ($LASTEXITCODE -ne 0) { throw "apksigner failed with exit code $LASTEXITCODE." }

    $apkVerification = & (Join-Path $buildTools.FullName 'apksigner.bat') verify --verbose --print-certs $signedApk 2>&1
    if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed with exit code $LASTEXITCODE." }
    $apkVerification | ForEach-Object { Write-Host $_ }
    $certificateMatch = [regex]::Match(($apkVerification | Out-String), 'certificate SHA-256 digest:\s*([0-9a-f]+)', 'IgnoreCase')
    if (-not $certificateMatch.Success -or $certificateMatch.Groups[1].Value -ine $metadata.certificateSha256) {
        throw 'The signed APK certificate does not match the permanent Takt signing identity.'
    }

    & (Join-Path $javaHome 'bin\jarsigner.exe') `
        -keystore $keyStorePath `
        -storepass:env TAKT_ANDROID_KEY_PASSWORD `
        -keypass:env TAKT_ANDROID_KEY_PASSWORD `
        -sigalg SHA256withRSA `
        -digestalg SHA-256 `
        -signedjar $signedAab `
        $unsignedAab `
        $alias
    if ($LASTEXITCODE -ne 0) { throw "AAB signing failed with exit code $LASTEXITCODE." }
    & (Join-Path $javaHome 'bin\jarsigner.exe') -verify $signedAab
    if ($LASTEXITCODE -ne 0) { throw "AAB signature verification failed with exit code $LASTEXITCODE." }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $apkArchive = [IO.Compression.ZipFile]::OpenRead($signedApk)
    try {
        $entryNames = [Collections.Generic.HashSet[string]]::new([string[]]$apkArchive.Entries.FullName)
        foreach ($target in $targets) {
            $entry = "lib/$($target.Abi)/libtakt_lib.so"
            if (-not $entryNames.Contains($entry)) { throw "Signed APK is missing $entry." }
        }
    }
    finally {
        $apkArchive.Dispose()
    }

    $releaseFiles = @($signedApk, $signedAab)
    $releaseFiles += Get-ChildItem -LiteralPath $appsDirectory -File |
        Where-Object { $_.Name -match '^Takt-\d+\.\d+\.\d+-(?:windows-x64-setup\.exe(?:\.sig)?|macos-(?:x64|arm64)\.(?:dmg|app\.tar\.gz(?:\.sig)?))$' } |
        Select-Object -ExpandProperty FullName
    $checksumLines = $releaseFiles | Sort-Object -Unique | ForEach-Object {
        "$(Get-Sha256 $_)  $([IO.Path]::GetFileName($_))"
    }
    [IO.File]::WriteAllLines((Join-Path $appsDirectory 'SHA256SUMS.txt'), $checksumLines, [Text.UTF8Encoding]::new($false))

    Write-Host "APK: $signedApk"
    Write-Host "APK SHA256: $(Get-Sha256 $signedApk)"
    Write-Host "AAB: $signedAab"
    Write-Host "AAB SHA256: $(Get-Sha256 $signedAab)"
    Write-Host "Certificate SHA-256: $($metadata.certificateSha256)"
    $finalCacheBytes = Get-DirectorySize $androidCargoCache
    if ($finalCacheBytes -gt $androidCargoCacheMaxBytes) {
        Remove-Item -LiteralPath $androidCargoCache -Recurse -Force
        Write-Host ('Removed Android dependency cache after it exceeded {0:N0} GiB.' -f ($androidCargoCacheMaxBytes / 1GB))
    }
    else {
        (Get-Item -LiteralPath $androidCargoCache -Force).LastWriteTimeUtc = [DateTime]::UtcNow
        Write-Host ('Retained {0:N2} GiB bounded Android dependency cache outside the repository.' -f ($finalCacheBytes / 1GB))
    }
    & (Join-Path $repoRoot 'scripts\clean-native-build-caches.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Native cache cleanup failed after Android packaging.' }
}
finally {
    if ($stagedFirebaseConfig -and (Test-Path -LiteralPath $firebaseConfigTarget -PathType Leaf)) {
        Remove-Item -LiteralPath $firebaseConfigTarget -Force
    }
    Remove-Item Env:TAKT_ANDROID_KEY_PASSWORD -ErrorAction SilentlyContinue
    if ($null -eq $previousCargoTargetDirectory) { Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue }
    else { $env:CARGO_TARGET_DIR = $previousCargoTargetDirectory }
    $password = $null
}
