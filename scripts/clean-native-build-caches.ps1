[CmdletBinding(SupportsShouldProcess = $true)]
param()

$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd(
    [IO.Path]::DirectorySeparatorChar,
    [IO.Path]::AltDirectorySeparatorChar
)
$repoPrefix = $repoRoot + [IO.Path]::DirectorySeparatorChar
$cachePaths = @(
    '.pytest_cache',
    '.test-tmp',
    '.build-temp',
    'src-tauri\target',
    'artifacts\cargo-target',
    'artifacts\toolchains',
    '.tools',
    'src-tauri\gen\android\app\build',
    'src-tauri\gen\android\.gradle',
    'src-tauri\gen\android\app\src\main\jniLibs',
    'output\ui-audit\cdp-profile',
    'output\ui-audit\focus-profile',
    'crypto\takt-mls\target'
)

$removedBytes = 0L
$removedCount = 0

foreach ($relativePath in $cachePaths) {
    $candidate = [IO.Path]::GetFullPath((Join-Path $repoRoot $relativePath))
    if (-not ($candidate + [IO.Path]::DirectorySeparatorChar).StartsWith(
        $repoPrefix,
        [StringComparison]::OrdinalIgnoreCase
    )) {
        throw "Refusing to clean a path outside the repository: $candidate"
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
        continue
    }

    $resolved = (Resolve-Path -LiteralPath $candidate).Path
    if (-not ($resolved + [IO.Path]::DirectorySeparatorChar).StartsWith(
        $repoPrefix,
        [StringComparison]::OrdinalIgnoreCase
    )) {
        throw "Refusing to clean a resolved path outside the repository: $resolved"
    }

    $size = [int64]((Get-ChildItem -LiteralPath $resolved -File -Force -Recurse -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum)
    if ($PSCmdlet.ShouldProcess($resolved, 'Remove generated native build cache')) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
        $removedBytes += $size
        $removedCount += 1
    }
}

Write-Host ('Removed {0} cache directories ({1:N2} GiB).' -f $removedCount, ($removedBytes / 1GB))
