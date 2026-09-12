param(
    [string]$Serial,
    [string]$PackageName = 'chat.meguneri.takt',
    [string]$OutputDirectory,
    [switch]$ExerciseDisplay
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $OutputDirectory) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $OutputDirectory = Join-Path $repoRoot "output\device-matrix\$stamp"
}
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$reportPath = Join-Path $OutputDirectory 'report.json'

$adbCommand = Get-Command adb.exe -ErrorAction SilentlyContinue
if (-not $adbCommand) {
    $sdkRoot = [Environment]::GetEnvironmentVariable('ANDROID_HOME', 'Process')
    if (-not $sdkRoot) { $sdkRoot = [Environment]::GetEnvironmentVariable('ANDROID_HOME', 'User') }
    $candidate = if ($sdkRoot) { Join-Path $sdkRoot 'platform-tools\adb.exe' } else { '' }
    if (-not $candidate -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        throw 'adb.exe is unavailable. Install Android SDK Platform Tools or set ANDROID_HOME.'
    }
    $adb = $candidate
}
else {
    $adb = $adbCommand.Source
}

# Keep this direct preflight visible: a physical matrix must never silently use an emulator.
$deviceListing = & $adb devices -l
if ($LASTEXITCODE -ne 0) { throw 'adb devices -l failed.' }
$connected = @($deviceListing | Select-String '^([^\s]+)\s+device(?:\s|$)' | ForEach-Object { $_.Matches[0].Groups[1].Value })
if ($Serial) {
    if ($connected -notcontains $Serial) { throw "Android device '$Serial' is not connected and authorized." }
}
elseif ($connected.Count -eq 1) {
    $Serial = $connected[0]
}
elseif ($connected.Count -eq 0) {
    $emptyReport = [ordered]@{
        at = (Get-Date).ToUniversalTime().ToString('o')
        status = 'NotRun'
        reason = 'No authorized physical Android device is connected.'
        devices = @()
    }
    $emptyReport | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    throw "No authorized Android device is connected. Evidence was written to $reportPath"
}
else {
    throw "Several Android devices are connected; pass -Serial explicitly: $($connected -join ', ')"
}

function Invoke-AdbShell([string[]]$Arguments) {
    $result = & $adb -s $Serial shell @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw "adb shell $($Arguments -join ' ') failed: $($result -join [Environment]::NewLine)" }
    return ($result -join [Environment]::NewLine).Trim()
}

function Read-Setting([string]$Namespace, [string]$Name) {
    return Invoke-AdbShell @('settings', 'get', $Namespace, $Name)
}

function Write-Setting([string]$Namespace, [string]$Name, [string]$Value) {
    Invoke-AdbShell @('settings', 'put', $Namespace, $Name, $Value) | Out-Null
}

$model = Invoke-AdbShell @('getprop', 'ro.product.model')
$product = Invoke-AdbShell @('getprop', 'ro.product.name')
$fingerprint = Invoke-AdbShell @('getprop', 'ro.build.fingerprint')
$hardware = Invoke-AdbShell @('getprop', 'ro.hardware')
$abi = Invoke-AdbShell @('getprop', 'ro.product.cpu.abilist')
$sdk = Invoke-AdbShell @('getprop', 'ro.build.version.sdk')
$physicalCharacteristic = Invoke-AdbShell @('getprop', 'ro.boot.qemu')
if ($physicalCharacteristic -eq '1' -or $hardware -match 'ranchu|goldfish') {
    throw "Device '$Serial' is an emulator. Physical hardware evidence is required."
}

$packagePath = & $adb -s $Serial shell pm path $PackageName 2>&1
$packageInstalled = $LASTEXITCODE -eq 0 -and ($packagePath -join '') -match '^package:'
$fontScale = Read-Setting 'system' 'font_scale'
$accelerometerRotation = Read-Setting 'system' 'accelerometer_rotation'
$userRotation = Read-Setting 'system' 'user_rotation'
$windowState = Invoke-AdbShell @('dumpsys', 'window', 'displays')
$inputMethodState = Invoke-AdbShell @('dumpsys', 'input_method')
$cameraState = Invoke-AdbShell @('dumpsys', 'media.camera')
$bluetoothState = Invoke-AdbShell @('dumpsys', 'bluetooth_manager')
$audioState = Invoke-AdbShell @('dumpsys', 'audio')
$storageState = Invoke-AdbShell @('df', '/data')

$displayEvidence = @()
if ($ExerciseDisplay) {
    try {
        Write-Setting 'system' 'font_scale' '2.0'
        foreach ($rotation in @('0', '1', '2', '3')) {
            Write-Setting 'system' 'accelerometer_rotation' '0'
            Write-Setting 'system' 'user_rotation' $rotation
            Start-Sleep -Milliseconds 750
            $displayEvidence += [ordered]@{
                rotation = $rotation
                fontScale = Read-Setting 'system' 'font_scale'
                window = Invoke-AdbShell @('dumpsys', 'window', 'displays')
            }
        }
    }
    finally {
        # Always restore user display settings, even when one scenario fails.
        Invoke-AdbShell @('settings', 'put', 'system', 'font_scale', $fontScale) | Out-Null
        Invoke-AdbShell @('settings', 'put', 'system', 'user_rotation', $userRotation) | Out-Null
        Invoke-AdbShell @('settings', 'put', 'system', 'accelerometer_rotation', $accelerometerRotation) | Out-Null
    }
}

$report = [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('o')
    status = 'Collected'
    serial = $Serial
    device = [ordered]@{ model = $model; product = $product; fingerprint = $fingerprint; hardware = $hardware; abi = $abi; sdk = $sdk }
    app = [ordered]@{ package = $PackageName; installed = $packageInstalled; path = ($packagePath -join [Environment]::NewLine).Trim() }
    inventory = [ordered]@{
        fontScale = $fontScale
        window = $windowState
        inputMethod = $inputMethodState
        camera = $cameraState
        bluetooth = $bluetoothState
        audio = $audioState
        storage = $storageState
    }
    automatedDisplayExercise = if ($ExerciseDisplay) { $displayEvidence } else { 'NotRun' }
    operatorChecks = [ordered]@{
        onScreenKeyboard = 'NotRun'
        externalKeyboard = 'NotRun'
        safeAreaAndCutout = 'NotRun'
        realCameraSwitchAndDisconnect = 'NotRun'
        bluetoothHeadsetSwitchAndDisconnect = 'NotRun'
        lowStorageSendRetry = 'NotRun'
        backgroundPushAndLockedScreen = 'NotRun'
    }
    note = 'Inventory is evidence, not a pass. Mark operatorChecks only after observing Takt on this physical device.'
}
$report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $reportPath -Encoding UTF8
Write-Host "Android device matrix evidence: $reportPath"
Write-Host 'Interactive hardware checks remain NotRun until an operator verifies them in Takt.'
