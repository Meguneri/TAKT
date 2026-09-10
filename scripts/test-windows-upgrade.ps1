param(
    [Parameter(Mandatory = $true)][string]$BaselineInstaller,
    [Parameter(Mandatory = $true)][string]$CandidateInstaller,
    [Parameter(Mandatory = $true)][string]$ExpectedVersion
)
$ErrorActionPreference = 'Stop'
$baseline = (Resolve-Path -LiteralPath $BaselineInstaller).Path
$candidate = (Resolve-Path -LiteralPath $CandidateInstaller).Path
$product = (Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot '../src-tauri/tauri.conf.json') | ConvertFrom-Json).productName
$installedExe = Join-Path (Join-Path $env:LOCALAPPDATA $product) 'takt.exe'
# Changes only the installed binary using the normal per-user installers.
# User data is retained. Do not interrupt an active application for this test.
if (Get-Process takt -ErrorAction SilentlyContinue) { throw 'Close Takt before testing the installer.' }
$previous = Start-Process -FilePath $baseline -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
if ($previous.ExitCode -ne 0) { throw "Baseline installer failed: $($previous.ExitCode)" }
$oldVersion = (Get-Item -LiteralPath $installedExe).VersionInfo.FileVersion
if ($oldVersion -eq $ExpectedVersion) { throw 'Baseline must differ from the candidate version.' }
# Model a lingering scanner/WebView handle that allows reads but blocks overwrite.
$lockedFile = [IO.File]::Open($installedExe, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
    $upgrade = Start-Process -FilePath $candidate -ArgumentList '/S' -WindowStyle Hidden -PassThru
    Start-Sleep -Milliseconds 3000
} finally { $lockedFile.Dispose() }
if (-not $upgrade.WaitForExit(30000)) { throw 'Upgrade did not finish.' }
if ($upgrade.ExitCode -ne 0) { throw "Upgrade failed: $($upgrade.ExitCode)" }
$actual = (Get-Item -LiteralPath $installedExe).VersionInfo.FileVersion
if ($actual -ne $ExpectedVersion) { throw "Old executable retained: $actual, expected $ExpectedVersion" }
Write-Output "Upgrade with a temporary file lock passed: $oldVersion -> $actual"
