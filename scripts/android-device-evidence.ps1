# Read-only ADB observations. Keep raw system output local to each parser.
# Unsupported counters stay null. Never substitute success, denial or 0.
function Read-DeviceField([string[]]$Arguments) {
    try {
        $value = Invoke-AdbShell $Arguments
        if ($value -notmatch '(?im)^\s*(Permission Denial|SecurityException|Error:|Unknown command)') { return $value }
    }
    catch { return $null }
}

function Find-Field([string]$Data, [string]$Pattern) {
    if ($Data -match $Pattern) { return $Matches[1] }
}

function Find-Number([string]$Data, [string]$Pattern) {
    if ($Data -match $Pattern) {
        return [double]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture)
    }
}

function Find-Switch([string]$Data, [string]$Pattern) {
    if ($Data -match $Pattern) { return $Matches[1] -eq 'true' }
}

function Measure-DeviceSample([double]$Elapsed) {
    $battery = Read-DeviceField @('dumpsys', 'battery')
    if ($battery -match 'UPDATES STOPPED') { $battery = '' }
    $temperature = Find-Number $battery '(?m)^\s*temperature:\s*(-?\d{1,4})\s*$'
    $level = Find-Number $battery '(?m)^\s*level:\s*(\d{1,3})\s*$'
    $scale = Find-Number $battery '(?m)^\s*scale:\s*([1-9]\d{0,2})\s*$'
    [string]$thermal = Read-DeviceField @('dumpsys', 'thermalservice')
    $cpuTemperatures = [regex]::Matches($thermal, 'Temperature\{mValue=(-?\d{1,3}(?:\.\d+)?),\s*mType=0,') |
        ForEach-Object { [double]::Parse($_.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture) } |
        Where-Object { $_ -gt 0 -and $_ -le 150 }
    [string]$cpu = Read-DeviceField @('dumpsys','cpuinfo')
    $name = [regex]::Escape($PackageName)
    $processes = [regex]::Matches($cpu, "(?m)^\s*(\d{1,4}(?:\.\d+)?)%\s+\d+/$name(?::[\w.-]+)?:\s") |
        ForEach-Object { [double]::Parse($_.Groups[1].Value, [Globalization.CultureInfo]::InvariantCulture) }
    $sample = [ordered]@{
        elapsedSeconds = [Math]::Round($Elapsed, 1)
        batteryC = if ($null -ne $temperature) { $temperature / 10 }
        batteryPercent = if ($null -ne $level -and $scale -and $level -le $scale) { [Math]::Round(100 * $level / $scale, 2) }
        chargeMicroAh = Find-Number $battery '(?m)^\s*Charge counter:\s*([1-9]\d{0,8})\s*$'
        suppliedPower = if ($battery -match '(?m)^\s*\w+ powered:\s*true\s*$') { $true }
            elseif ($battery -match '(?m)^\s*USB powered:\s*false\s*$' -and $battery -match '(?m)^\s*AC powered:\s*false\s*$') { $false }
        thermalStatus = Find-Number $thermal '(?m)^\s*Thermal Status:\s*([0-6])\s*$'
        hottestCpuC = if ($null -ne $cpuTemperatures) { ($cpuTemperatures | Measure-Object -Maximum).Maximum }
        appCpuPercent = if ($null -ne $processes) { [Math]::Round(($processes | Measure-Object -Sum).Sum, 2) }
        deviceCpuPercent = Find-Number $cpu '(?m)^\s*(\d{1,3}(?:\.\d+)?)%\s+TOTAL:'
        cpuSampleAgeMs = Find-Number $cpu '(?m)^CPU usage from \d+ms to (\d+)ms ago'
        cpuSampleStartMsAgo = Find-Number $cpu '(?m)^CPU usage from (\d+)ms to \d+ms ago'
        deepIdle = Find-Field (Read-DeviceField @('dumpsys','deviceidle','get','deep')) '^(ACTIVE|INACTIVE|IDLE_PENDING|SENSING|LOCATING|IDLE|IDLE_MAINTENANCE|QUICK_DOZE_DELAY)$'
        wakefulness = Find-Field (Read-DeviceField @('dumpsys','power')) '(?m)^\s*mWakefulness=(Awake|Asleep|Dozing|Dreaming)\s*$'
    }
    if ($Scenario -in 'Inventory','Typing','Rotation') {
        $display = Read-DeviceField @('dumpsys', 'window', 'displays')
        $sample.rotationDegrees = Find-Number $display '\b(?:mRotation|mCurrentRotation)\s*=\s*ROTATION_(0|90|180|270)\b'
        if ($null -eq $sample.rotationDegrees) {
            $index = Find-Number $display '\b(?:mRotation|mCurrentRotation)\s*=\s*([0-3])\b'
            if ($null -ne $index) { $sample.rotationDegrees = 90 * $index }
        }
        $sample.keyboardShown = Find-Switch (Read-DeviceField @('dumpsys', 'input_method')) '\bmInputShown=(true|false)\b'
        $sample.fontScale = Find-Number (Read-DeviceField @('settings','get','system','font_scale')) '^([0-9](?:\.\d{1,4})?)$'
    }
    return $sample
}

function Read-OperatorChecks([bool]$Interactive) {
    $prompts = [ordered]@{
        onScreenKeyboard = 'Can type, tap, long press and expand reactions at both edges with the IME open'
        externalKeyboard = 'External keyboard works'
        safeAreaAndCutout = 'Controls stay accessible around cutout and gesture bar'
        rotationScale = 'Rotation preserves app scale and draft'
        wallpaperTouch = 'Tapping does not animate the stars'
        realCameraSwitchAndDisconnect = 'Camera switches and disconnects safely'
        bluetoothHeadsetSwitchAndDisconnect = 'Headset switches and disconnects safely'
        lowStorageSendRetry = 'Send and retry succeed under low storage'
        voicePermission = 'Mic refusal and re-grant leave voice recording usable'
        appMute = 'Takt mute suppresses notifications while OS permits them'
        systemMute = 'OS block suppresses notifications while Takt permits them'
        permissionRestore = 'Notifications work after permission and channel are restored'
        backgroundPushAndLockedScreen = 'FCM arrives while locked and in background'
        dozeDelivery = 'FCM observed during confirmed natural Doze'
        closedAppPush = 'FCM arrives after dismissing the app task'
        notificationTarget = 'Tap opens the exact message in the expected account'
        coldEmojiAvatar = 'Cold emoji-leading sender has their own portrait'
        missingPhoto = 'No photo gives a letter or neutral icon'
        recoveredPhoto = 'Sender portrait recovers after temporary outage'
        groupSender = 'Group notification uses sender portrait'
        chatHeaderAndList = 'Conversation header and chat list show correct portraits'
    }
    $answers = [ordered]@{}
    foreach ($entry in $prompts.GetEnumerator()) {
        $answers[$entry.Key] = 'NotRun'
        if ($Interactive) {
            $answer = Read-Host ($entry.Value + ' [p=pass, f=fail, Enter=not run]')
            if ($answer -eq 'p') { $answers[$entry.Key] = 'Pass' }
            elseif ($answer -eq 'f') { $answers[$entry.Key] = 'Fail' }
        }
    }
    return $answers
}

function New-AndroidEvidence {
    $package = Read-DeviceField @('dumpsys','package',$PackageName)
    $user = Find-Field (Read-DeviceField @('am','get-current-user')) '^(\d{1,8})$'
    $permissions = ''
    if ($null -ne $user -and $package -match "(?ms)^\s*User ${user}:\s*(.*?)(?=^\s*User \d+:|\z)") {
        $permissions = $Matches[1]
    }
    $op = Read-DeviceField @('cmd','appops','get',$PackageName,'POST_NOTIFICATION')
    $report = [ordered]@{
        schema = 2
        privacy = 'Redacted'
        status = if ($packageInstalled) { 'Collected' } else { 'NotRun' }
        scenario = $Scenario
        device = [ordered]@{
            sdk = Find-Number $sdk '^(\d{1,3})$'
            android = Find-Field (Read-DeviceField @('getprop','ro.build.version.release')) '^(\d{1,2}(?:\.\d{1,3}){0,2})$'
            webView = Find-Field (Read-DeviceField @('dumpsys','webviewupdate')) 'Current WebView package [^\r\n]+,\s*(\d+(?:\.\d+){1,4})\)'
        }
        app = [ordered]@{
            installed = $packageInstalled
            version = Find-Field $package '(?m)^\s*versionName=(\d{1,4}(?:\.\d{1,6}){1,3})\s*$'
            notificationsPermission = Find-Switch $permissions 'android\.permission\.POST_NOTIFICATIONS:\s*granted=(true|false)\b'
            microphonePermission = Find-Switch $permissions 'android\.permission\.RECORD_AUDIO:\s*granted=(true|false)\b'
            cameraPermission = Find-Switch $permissions 'android\.permission\.CAMERA:\s*granted=(true|false)\b'
            notificationAppOp = Find-Field $op '(?m)^\s*POST_NOTIFICATION:\s*(allow|ignore|deny|foreground|default)\b'
        }
        samples = @()
        dischargeMilliAh = $null
        operatorChecks = $null
    }
    if ($packageInstalled) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $duration = if ($Scenario -eq 'Inventory') { 0 } else { $Seconds }
        do {
            $elapsed = $clock.Elapsed.TotalSeconds
            $report.samples += Measure-DeviceSample $elapsed
            if ($elapsed -ge $duration) { break }
            $remaining = $duration - $clock.Elapsed.TotalSeconds
            if ($remaining -gt 0) {
                Start-Sleep -Milliseconds ([Math]::Ceiling(1000 * [Math]::Min([double]$IntervalSeconds, $remaining)))
            }
        } while ($true)
        $clock.Stop()
        $startCharge = $report.samples[0].chargeMicroAh
        $endCharge = $report.samples[-1].chargeMicroAh
        $unsupported = @($report.samples | Where-Object { $_.suppliedPower -ne $false -or $null -eq $_.chargeMicroAh })
        if ($report.samples.Count -ge 2 -and $unsupported.Count -eq 0 -and $endCharge -le $startCharge) {
            $report.dischargeMilliAh = ($startCharge - $endCharge) / 1000
        }
    }
    $report.operatorChecks = Read-OperatorChecks ($Checklist -and $packageInstalled)
    return $report
}
