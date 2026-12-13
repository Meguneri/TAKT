param(
    [string]$SigningDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\signing'),
    [string]$ReleaseGateReceipt = '',
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$BenchmarkRun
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
if ($BenchmarkRun) { $appsDirectory = Join-Path $repoRoot ".build-temp\bench-$BenchmarkRun\android" }
$buildCacheRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Takt\build-cache'))
$androidCargoCache = [IO.Path]::GetFullPath((Join-Path $buildCacheRoot 'android-cargo-target'))
$previousCargoTargetDirectory = [Environment]::GetEnvironmentVariable('CARGO_TARGET_DIR', 'Process')
$previousAssetProfile = [Environment]::GetEnvironmentVariable('TAKT_NATIVE_ASSET_PROFILE', 'Process')
$sdkRoot = Use-UserEnvironmentVariable 'ANDROID_HOME'
$javaHome = Use-UserEnvironmentVariable 'JAVA_HOME'
$ndkHome = Use-UserEnvironmentVariable 'NDK_HOME'
$configuredVersion = (Get-Content -Raw -LiteralPath (Join-Path $tauriRoot 'tauri.conf.json') | ConvertFrom-Json).version
$validatedReleaseReceipt = $false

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
$env:TAKT_ANDROID_KEYSTORE_PATH = $keyStorePath
$env:TAKT_ANDROID_KEY_ALIAS = $alias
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
    }
    New-Item -ItemType Directory -Path $androidCargoCache -Force | Out-Null
    $env:CARGO_TARGET_DIR = $androidCargoCache
    Write-Host "Using bounded Android dependency cache: $androidCargoCache"
}

try {
    if (-not $ReleaseGateReceipt) {
        $candidate = Join-Path $repoRoot ('.build-temp\gate-' + [Guid]::NewGuid().ToString('N') + '.json')
        & node (Join-Path $repoRoot 'scripts\check-release.mjs') --receipt-if-clean $candidate
        if ($LASTEXITCODE -ne 0) { throw 'Release checks failed; Android packaging stopped.' }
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
            else {
                $passedAt = [DateTimeOffset]::Parse(
                    [string]$passedAtValue,
                    [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::RoundtripKind
                )
            }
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
    $env:TAKT_NATIVE_ASSET_PROFILE = 'android'
    & node (Join-Path $repoRoot 'scripts\build-native-client.mjs') --android
    if ($LASTEXITCODE -ne 0) { throw 'Native frontend preparation failed.' }
    if (-not $validatedReleaseReceipt) {
        $env:RUST_TEST_THREADS = '1'
        & $cargo test --manifest-path (Join-Path $tauriRoot 'Cargo.toml') --locked -q -- --test-threads=1
        if ($LASTEXITCODE -ne 0) { throw 'Native regression checks failed; Android packaging stopped.' }
    }
    # A verified receipt already covers host loopback tests outside this
    # protected signing process. Keep the persistent Android cache exclusively
    # for cross-compilation so hardened Windows loopback policy cannot taint it.
    Initialize-AndroidCargoCache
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
        $nativeText = (($nativeOutput | ForEach-Object { [string]$_ }) -join [Environment]::NewLine) -replace '\x1b\[[\d;]*m', ''
        # Windows without Developer Mode can fail after Cargo has succeeded.
        # A different failure must never be masked by an old cached library.
        $rustTarget = [regex]::Escape($target.Rust)
        $abi = [regex]::Escape($target.Abi)
        $linkFailure = $nativeText -match 'Finished .release. profile' -and
            $nativeText -match "Failed to create a symbolic link from .*$rustTarget[\\/]+release[\\/]+libtakt_lib\.so.*[\\/]+$abi[\\/]+libtakt_lib\.so" -and
            $nativeText -match 'Creation symbolic link is not allowed'
        if ($nativeExit -ne 0 -and -not $linkFailure) {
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

    $gradleApk = Join-Path $androidRoot 'app\build\outputs\apk\universal\release\app-universal-release.apk'
    $gradleAab = Join-Path $androidRoot 'app\build\outputs\bundle\universalRelease\app-universal-release.aab'
    foreach ($package in @($gradleApk, $gradleAab)) {
        if (-not (Test-Path -LiteralPath $package -PathType Leaf)) { throw "Gradle did not produce $package." }
    }
    if ((Get-Item -LiteralPath $gradleApk).Length -gt 150MB) {
        throw 'APK exceeds the installed Android updater limit (150 MiB). Publication stopped.'
    }

    $buildTools = Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'build-tools') -Directory |
        Where-Object { $_.Name -match '^\d+(\.\d+)+$' } |
        Sort-Object { [version]$_.Name } -Descending |
        Select-Object -First 1
    if (-not $buildTools) { throw 'Android Build Tools are not installed.' }

    New-Item -ItemType Directory -Path $appsDirectory -Force | Out-Null
    $version = $configuredVersion
    $signedApk = Join-Path $appsDirectory "Takt-$version-android-universal-release.apk"
    $signedAab = Join-Path $appsDirectory "Takt-$version-android-universal-release.aab"

    $badging = & (Join-Path $buildTools.FullName 'aapt.exe') dump badging $gradleApk
    $identity = [regex]::Match(($badging | Out-String), "package: name='chat\.meguneri\.takt' versionCode='(\d+)' versionName='([^']+)'")
    $expectedCode = 0
    foreach ($part in $version.Split('.')) { $expectedCode = $expectedCode * 1000 + [int]$part }
    if ($LASTEXITCODE -ne 0 -or -not $identity.Success -or $identity.Groups[2].Value -ne $version -or
        [int]$identity.Groups[1].Value -ne $expectedCode -or $badging -notcontains "sdkVersion:'24'") {
        throw 'APK identity, version or Android compatibility mismatch.'
    }
    Copy-Item -LiteralPath $gradleApk -Destination $signedApk -Force
    Copy-Item -LiteralPath $gradleAab -Destination $signedAab -Force
    & (Join-Path $buildTools.FullName 'zipalign.exe') -c -p 4 $signedApk
    if ($LASTEXITCODE -ne 0) { throw "Gradle APK alignment verification failed with exit code $LASTEXITCODE." }

    $apkVerification = & (Join-Path $buildTools.FullName 'apksigner.bat') verify --verbose --print-certs $signedApk 2>&1
    if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed with exit code $LASTEXITCODE." }
    $apkVerification | ForEach-Object { Write-Host $_ }
    $certificateMatch = [regex]::Match(($apkVerification | Out-String), 'certificate SHA-256 digest:\s*([0-9a-f]+)', 'IgnoreCase')
    if (-not $certificateMatch.Success -or $certificateMatch.Groups[1].Value -ine $metadata.certificateSha256) {
        throw 'The signed APK certificate does not match the permanent Takt signing identity.'
    }

    & (Join-Path $javaHome 'bin\jarsigner.exe') -verify $signedAab
    if ($LASTEXITCODE -ne 0) { throw "AAB signature verification failed with exit code $LASTEXITCODE." }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $apkArchive = [IO.Compression.ZipFile]::OpenRead($signedApk)
    $aabArchive = [IO.Compression.ZipFile]::OpenRead($signedAab)
    try {
        $stripped = Join-Path $androidRoot 'app\build\intermediates\stripped_native_libs\universalRelease\stripUniversalReleaseDebugSymbols\out'
        foreach ($target in $targets) {
            $entry = "lib/$($target.Abi)/libtakt_lib.so"
            $expected = Get-Sha256 (Join-Path $stripped $entry)
            foreach ($library in @($apkArchive.GetEntry($entry), $aabArchive.GetEntry("base/$entry"))) {
                if (-not $library) { throw "Signed Android package is missing $entry." }
                $stream = $library.Open()
                $digest = [Security.Cryptography.SHA256]::Create()
                try { $hash = [BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-', '') }
                finally { $digest.Dispose(); $stream.Dispose() }
                if ($hash -ne $expected) { throw "Stale native library in $($library.FullName)." }
            }
        }
    }
    finally {
        $aabArchive.Dispose()
        $apkArchive.Dispose()
    }

    $releaseFiles = @($signedApk, $signedAab)
    $releaseFiles += Get-ChildItem -LiteralPath $appsDirectory -File |
        Where-Object { $_.Name.StartsWith("Takt-$version-") -and $_.Name -match '^Takt-\d+\.\d+\.\d+-(?:windows-x64-setup\.exe(?:\.sig)?|macos-(?:x64|arm64)\.(?:dmg|app\.tar\.gz(?:\.sig)?))$' } |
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
    (Get-Item -LiteralPath $androidCargoCache -Force).LastWriteTimeUtc = [DateTime]::UtcNow
    Write-Host ('Preserved {0:N2} GiB Android compilation cache outside the repository.' -f ($finalCacheBytes / 1GB))
    Write-Host 'Preserved Gradle, JNI and native compilation outputs for the next Android build.'
}
finally {
    if ($null -eq $previousAssetProfile) { Remove-Item Env:TAKT_NATIVE_ASSET_PROFILE -ErrorAction SilentlyContinue }
    else { $env:TAKT_NATIVE_ASSET_PROFILE = $previousAssetProfile }
    if ($stagedFirebaseConfig -and (Test-Path -LiteralPath $firebaseConfigTarget -PathType Leaf)) {
        Remove-Item -LiteralPath $firebaseConfigTarget -Force
    }
    Remove-Item Env:TAKT_ANDROID_KEYSTORE_PATH -ErrorAction SilentlyContinue
    Remove-Item Env:TAKT_ANDROID_KEY_ALIAS -ErrorAction SilentlyContinue
    Remove-Item Env:TAKT_ANDROID_KEY_PASSWORD -ErrorAction SilentlyContinue
    if ($null -eq $previousCargoTargetDirectory) { Remove-Item Env:CARGO_TARGET_DIR -ErrorAction SilentlyContinue }
    else { $env:CARGO_TARGET_DIR = $previousCargoTargetDirectory }
    $password = $null
}
