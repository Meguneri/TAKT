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

$command = "call `"$vcvars`" && `"$cargoPath`" test --manifest-path src-tauri/Cargo.toml -q && `"$cargoPath`" tauri build --bundles nsis"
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

$config = Get-Content -LiteralPath (Join-Path $tauriRoot "tauri.conf.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $config.version
$cargoTargetRoot = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR, $repoRoot) } else { Join-Path $tauriRoot 'target' }
$installerPath = Join-Path $cargoTargetRoot "release\bundle\nsis\$($config.productName)_$($version)_x64-setup.exe"
$installer = Get-Item -LiteralPath $installerPath -ErrorAction Stop
if ($installer.VersionInfo.FileVersion -ne $version) {
    throw "Installer metadata does not match requested version $version."
}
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
