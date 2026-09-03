$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $repoRoot "src-tauri"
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

$command = "call `"$vcvars`" && `"$cargoPath`" tauri build --bundles nsis"
Push-Location $repoRoot
try {
    & $env:ComSpec /d /c $command
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri Windows build failed with exit code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}

$installer = Get-ChildItem -LiteralPath (Join-Path $tauriRoot "target\release\bundle\nsis") -Filter "*-setup.exe" -File |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $installer) {
    throw "Tauri did not produce an NSIS installer."
}

$version = (Get-Content -LiteralPath (Join-Path $tauriRoot "tauri.conf.json") -Raw | ConvertFrom-Json).version
$appsDirectory = Join-Path $repoRoot "artifacts\apps"
New-Item -ItemType Directory -Path $appsDirectory -Force | Out-Null
$output = Join-Path $appsDirectory "Takt-$version-windows-x64-setup.exe"
Copy-Item -LiteralPath $installer.FullName -Destination $output -Force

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
Write-Host "SHA256: $hash"
