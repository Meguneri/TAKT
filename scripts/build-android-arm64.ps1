param(
    [ValidateSet("Debug", "Release")]
    [string]$Configuration = "Debug",
    [switch]$TestSign
)

$ErrorActionPreference = "Stop"

function Use-UserEnvironmentVariable([string]$Name) {
    $value = [Environment]::GetEnvironmentVariable($Name, "Process")
    if (-not $value) {
        $value = [Environment]::GetEnvironmentVariable($Name, "User")
        if ($value) {
            [Environment]::SetEnvironmentVariable($Name, $value, "Process")
        }
    }
    return $value
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $repoRoot "src-tauri"
$androidRoot = Join-Path $tauriRoot "gen\android"
$sdkRoot = Use-UserEnvironmentVariable "ANDROID_HOME"
$javaHome = Use-UserEnvironmentVariable "JAVA_HOME"
$ndkHome = Use-UserEnvironmentVariable "NDK_HOME"

if (-not $sdkRoot -or -not (Test-Path -LiteralPath $sdkRoot -PathType Container)) {
    throw "ANDROID_HOME does not point to an installed Android SDK."
}
if (-not $javaHome -or -not (Test-Path -LiteralPath (Join-Path $javaHome "bin\java.exe") -PathType Leaf)) {
    throw "JAVA_HOME does not point to a JDK installation."
}
if (-not $ndkHome -or -not (Test-Path -LiteralPath $ndkHome -PathType Container)) {
    throw "NDK_HOME does not point to an Android NDK installation."
}
if (-not (Test-Path -LiteralPath (Join-Path $androidRoot "gradlew.bat") -PathType Leaf)) {
    throw "Android project is missing. Run 'cargo tauri android init' first."
}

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

$env:Path = "$(Split-Path -Parent $cargoPath);$(Join-Path $javaHome 'bin');$env:Path"
& node (Join-Path $repoRoot 'scripts\check-release.mjs')
if ($LASTEXITCODE -ne 0) {
    throw "Release checks failed; Android packaging stopped."
}
& $cargoPath test --manifest-path (Join-Path $tauriRoot 'Cargo.toml') --locked -q
if ($LASTEXITCODE -ne 0) {
    throw "Native regression checks failed; Android packaging stopped."
}
$profileName = $Configuration.ToLowerInvariant()
$tauriArgs = @("tauri", "android", "build", "--apk", "--target", "aarch64", "--ci")
if ($Configuration -eq "Debug") {
    $tauriArgs += "--debug"
}

# cargo-mobile uses a symbolic link on Windows. When Developer Mode is disabled,
# compilation still succeeds before that link attempt. Accept only that exact
# failure, then copy the generated library and let Gradle package it normally.
$savedErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $nativeOutput = & $cargoPath @tauriArgs 2>&1
    $nativeExit = $LASTEXITCODE
}
finally {
    $ErrorActionPreference = $savedErrorActionPreference
}
$nativeOutput | ForEach-Object { Write-Host $_ }
$nativeText = $nativeOutput | Out-String

$nativeLibrary = Join-Path $tauriRoot "target\aarch64-linux-android\$profileName\libtakt_lib.so"
if ($nativeExit -ne 0 -and $nativeText -notmatch "Creation symbolic link is not allowed") {
    throw "Tauri Android compilation failed with exit code $nativeExit."
}
if (-not (Test-Path -LiteralPath $nativeLibrary -PathType Leaf)) {
    throw "Tauri did not produce $nativeLibrary."
}

$jniDirectory = Join-Path $androidRoot "app\src\main\jniLibs\arm64-v8a"
New-Item -ItemType Directory -Path $jniDirectory -Force | Out-Null
Copy-Item -LiteralPath $nativeLibrary -Destination (Join-Path $jniDirectory "libtakt_lib.so") -Force

$gradleTask = "assembleArm64$Configuration"
$rustTask = "rustBuildArm64$Configuration"
Push-Location $androidRoot
try {
    & ".\gradlew.bat" --no-daemon $gradleTask -x $rustTask
    if ($LASTEXITCODE -ne 0) {
        throw "Gradle failed with exit code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}

$apkDirectory = Join-Path $androidRoot "app\build\outputs\apk\arm64\$profileName"
if ($Configuration -eq "Debug") {
    $apk = Join-Path $apkDirectory "app-arm64-debug.apk"
}
else {
    $apk = Join-Path $apkDirectory "app-arm64-release-unsigned.apk"
}
if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) {
    throw "Gradle did not produce the expected APK: $apk"
}

$appsDirectory = Join-Path $repoRoot "artifacts\apps"
New-Item -ItemType Directory -Path $appsDirectory -Force | Out-Null
$version = (Get-Content -LiteralPath (Join-Path $tauriRoot "tauri.conf.json") -Raw | ConvertFrom-Json).version

if ($Configuration -eq "Release" -and $TestSign) {
    $buildTools = Get-ChildItem -LiteralPath (Join-Path $sdkRoot "build-tools") -Directory |
        Where-Object { $_.Name -match "^\d+(\.\d+)+$" } |
        Sort-Object { [version]$_.Name } -Descending |
        Select-Object -First 1
    if (-not $buildTools) {
        throw "Android Build Tools are not installed."
    }

    $debugKey = Join-Path $env:USERPROFILE ".android\debug.keystore"
    if (-not (Test-Path -LiteralPath $debugKey -PathType Leaf)) {
        throw "Android debug keystore is missing. Build a Debug APK once first."
    }

    $aligned = Join-Path $apkDirectory "app-arm64-release-aligned.apk"
    $output = Join-Path $appsDirectory "Takt-$version-android-arm64-test.apk"
    & (Join-Path $buildTools.FullName "zipalign.exe") -p -f 4 $apk $aligned
    if ($LASTEXITCODE -ne 0) {
        throw "zipalign failed with exit code $LASTEXITCODE."
    }
    & (Join-Path $buildTools.FullName "apksigner.bat") sign `
        --ks $debugKey `
        --ks-key-alias androiddebugkey `
        --ks-pass pass:android `
        --key-pass pass:android `
        --out $output `
        $aligned
    if ($LASTEXITCODE -ne 0) {
        throw "apksigner failed with exit code $LASTEXITCODE."
    }
}
else {
    $suffix = if ($Configuration -eq "Debug") { "debug" } else { "unsigned" }
    $output = Join-Path $appsDirectory "Takt-$version-android-arm64-$suffix.apk"
    Copy-Item -LiteralPath $apk -Destination $output -Force
}

$sha256 = [System.Security.Cryptography.SHA256]::Create()
$stream = [System.IO.File]::OpenRead($output)
try {
    $hash = [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace("-", "")
}
finally {
    $stream.Dispose()
    $sha256.Dispose()
}
Write-Host "APK: $output"
Write-Host "SHA256: $hash"
& (Join-Path $repoRoot 'scripts\clean-native-build-caches.ps1')
if ($LASTEXITCODE -ne 0) { throw 'Native cache cleanup failed after Android packaging.' }
