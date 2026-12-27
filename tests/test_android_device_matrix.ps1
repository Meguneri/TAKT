# Standalone PowerShell contract test. The fake adb is deliberately limited to
# the collector's read-only command list. No physical device is contacted.
param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path ([IO.Path]::GetTempPath()) ('takt-matrix-' + [guid]::NewGuid())
}
$collector = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/check-android-device-matrix.ps1'
$fixture = @{ mode = ''; samples = 0; violations = @() }

function Assert-Matrix([bool]$Condition, [string]$Description) {
    if (-not $Condition) { throw "Matrix assertion failed: $Description" }
}

function Get-Command([string]$Name) {
    if ($Name -ne 'adb.exe') { throw "Unknown fake command: $Name" }
    return [pscustomobject]@{ Source = 'Invoke-MatrixFixture' }
}

function Read-Host([string]$Prompt) {
    if ($Prompt -like 'Mic refusal*') { return 'p' }
    if ($Prompt -like 'Sender portrait recovers*') { return 'f' }
    return 'PRIVATE_UNTRUSTED_TEXT'
}

function Invoke-MatrixFixture {
    $global:LASTEXITCODE = 0
    if (($args -join ' ') -eq 'devices -l') {
        if ($fixture.mode -ne 'none') { 'PRIVATE_SERIAL device product:PRIVATE_MODEL' }
        return
    }
    if (($args[0..2] -join ' ') -ne '-s PRIVATE_SERIAL shell') { throw 'Unexpected adb target.' }
    $command = $args[3..($args.Count - 1)] -join ' '
    switch -Exact ($command) {
        'getprop ro.hardware' { return 'PRIVATE_HARDWARE' }
        'getprop ro.build.version.sdk' { return '34' }
        'getprop ro.build.version.release' { return '14' }
        'getprop ro.boot.qemu' { return '0' }
        'getprop ro.kernel.qemu' { if ($fixture.mode -eq 'virtual') { return '1' }; return '' }
        'pm path chat.meguneri.takt' {
            if ($fixture.mode -eq 'missing') { $global:LASTEXITCODE = 1; return '' }
            return 'package:/data/PRIVATE_APK'
        }
        'dumpsys package chat.meguneri.takt' {
            return @'
versionName=0.8.210
installerPackageName=PRIVATE_INSTALLER
User 0: installed=true
  android.permission.POST_NOTIFICATIONS: granted=false
User 10: installed=true
  android.permission.POST_NOTIFICATIONS: granted=true, flags=[]
  android.permission.RECORD_AUDIO: granted=false
User 11: installed=true
  android.permission.CAMERA: granted=true
'@
        }
        'am get-current-user' { return '10' }
        'cmd appops get chat.meguneri.takt POST_NOTIFICATION' { return 'POST_NOTIFICATION: ignore; PRIVATE_TIMESTAMP' }
        'dumpsys webviewupdate' { return 'Current WebView package (name, version): (PRIVATE_BROWSER, 135.0.7012.41)' }
        'dumpsys battery' {
            $fixture.samples++
            if ($fixture.mode -eq 'unsupported') { return 'Permission Denial: PRIVATE_BATTERY' }
            $usb = $fixture.mode -eq 'plugged'
            $charge = 3900000 - 3600 * $fixture.samples
            return "AC powered: false`nUSB powered: $usb`nCharge counter: $charge`nlevel: 57`nscale: 100`ntemperature: 314"
        }
        'dumpsys thermalservice' {
            if ($fixture.mode -eq 'unsupported') { $global:LASTEXITCODE = 1; return 'PRIVATE_FAILURE' }
            return @'
Thermal Status: 2
Temperature{mValue=38.0, mType=0, mName=PRIVATE_CPU_1}
Temperature{mValue=42.6, mType=0, mName=PRIVATE_CPU_2}
Temperature{mValue=69.0, mType=1, mName=PRIVATE_GPU}
'@
        }
        'dumpsys cpuinfo' {
            if ($fixture.mode -eq 'unsupported') { return '2% 17/PRIVATE_OTHER: 2% user' }
            return @'
CPU usage from 12000ms to 170ms ago (PRIVATE_TIME):
  8.3% 248/chat.meguneri.takt: 8.3% user
  2% 100/chat.meguneri.takt:push: 2% kernel
  7% 109/chat.meguneri.takt.other: 7% user
  4% 440/PRIVATE_NEIGHBOR: 4% user
21% TOTAL: 12% user + 9% kernel
'@
        }
        'dumpsys deviceidle get deep' { return 'IDLE' }
        'dumpsys power' { return 'mWakefulness=Asleep' }
        'dumpsys window displays' { return 'mRotation=ROTATION_270 PRIVATE_APP' }
        'dumpsys input_method' { return 'mInputShown=true PRIVATE_KEYBOARD' }
        'settings get system font_scale' { return '1.25' }
        default {
            $fixture.violations += $command
            throw 'Unexpected command outside the read-only list.'
        }
    }
}

function Read-TestReport([string]$Mode, [string]$Phase = 'Inventory') {
    $fixture.mode = $Mode
    $fixture.samples = 0
    $folder = Join-Path $OutputDirectory $Mode
    & $collector -OutputDirectory $folder -Scenario $Phase -Seconds 1 -IntervalSeconds 1 -Checklist
    $text = Get-Content (Join-Path $folder 'report.json') -Raw
    Assert-Matrix ($text -notmatch 'PRIVATE|chat\.meguneri|serial|fingerprint|/data/|installer|\.apk') 'No private fields'
    Assert-Matrix ($fixture.violations.Count -eq 0) 'Only read-only commands'
    return ($text | ConvertFrom-Json)
}

$report = Read-TestReport 'observed' 'Rotation'
Assert-Matrix ($report.device.sdk -eq 34 -and $report.device.webView -eq '135.0.7012.41') 'Platform versions'
Assert-Matrix ($report.app.installed -and $report.app.version -eq '0.8.210') 'App version'
Assert-Matrix ($report.app.notificationsPermission -eq $true -and $report.app.microphonePermission -eq $false) 'Active profile permissions'
Assert-Matrix ($null -eq $report.app.cameraPermission -and $report.app.notificationAppOp -eq 'ignore') 'No foreign profile'
$sample = $report.samples[0]
Assert-Matrix ($sample.batteryC -eq 31.4 -and $sample.batteryPercent -eq 57) 'Battery units'
Assert-Matrix ($sample.hottestCpuC -eq 42.6 -and $sample.thermalStatus -eq 2) 'CPU sensors'
Assert-Matrix ($sample.appCpuPercent -eq 10.3 -and $sample.cpuSampleAgeMs -eq 170) 'Only app processes'
Assert-Matrix ($sample.deviceCpuPercent -eq 21 -and $report.privacy -eq 'Redacted') 'Overall CPU and report type'
Assert-Matrix ($sample.deepIdle -eq 'IDLE' -and $sample.wakefulness -eq 'Asleep') 'Doze state'
Assert-Matrix ($sample.keyboardShown -and $sample.fontScale -eq 1.25 -and $sample.rotationDegrees -eq 270) 'Display and IME'
Assert-Matrix ($report.samples.Count -eq 2 -and $report.dischargeMilliAh -eq 3.6) 'Charge delta'
Assert-Matrix ($report.operatorChecks.voicePermission -eq 'Pass' -and $report.operatorChecks.recoveredPhoto -eq 'Fail') 'Operator answers'
Assert-Matrix ($report.operatorChecks.dozeDelivery -eq 'NotRun') 'No inferred device pass'
$report = Read-TestReport 'plugged' 'Idle'
Assert-Matrix ($null -eq $report.dischargeMilliAh) 'Do not infer discharge on USB'
$report = Read-TestReport 'unsupported'
Assert-Matrix ($null -eq $report.samples[0].appCpuPercent -and $null -eq $report.samples[0].hottestCpuC) 'Missing CPU counters'
Assert-Matrix ($null -eq $report.samples[0].batteryC) 'Unavailable battery'
$report = Read-TestReport 'missing'
Assert-Matrix ($report.status -eq 'NotRun' -and $report.operatorChecks.voicePermission -eq 'NotRun') 'Uninstalled app'
foreach ($kind in 'virtual','none') {
    $rejected = $false
    try { $null = Read-TestReport $kind }
    catch { $rejected = $_.Exception.Message -match 'Emulator rejected|No authorized Android device' }
    Assert-Matrix $rejected "Reject $kind"
}
Write-Host 'Android matrix fixtures passed.'
