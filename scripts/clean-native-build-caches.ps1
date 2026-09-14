[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$PreserveReleaseGateReceipt = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd(
    [IO.Path]::DirectorySeparatorChar,
    [IO.Path]::AltDirectorySeparatorChar
)
$repoPrefix = $repoRoot + [IO.Path]::DirectorySeparatorChar
$preservedReceiptDirectory = ''
if ($PreserveReleaseGateReceipt) {
    $receiptRoot = [IO.Path]::GetFullPath((Join-Path $repoRoot '.build-temp'))
    $receiptPath = [IO.Path]::GetFullPath($PreserveReleaseGateReceipt)
    if (-not $receiptPath.StartsWith($receiptRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Preserved release gate receipt must be inside the repository .build-temp directory.'
    }
    if (-not (Test-Path -LiteralPath $receiptPath -PathType Leaf)) {
        throw 'Preserved release gate receipt does not exist.'
    }
    $preservedReceiptDirectory = $receiptRoot
}
$cachePaths = @(
    '.pytest_cache',
    '.test-tmp',
    '.build-temp',
    '.audit-playwright',
    'src-tauri\target',
    'artifacts\cargo-target',
    'src-tauri\gen\android\app\build',
    'src-tauri\gen\android\.gradle',
    'src-tauri\gen\android\app\src\main\jniLibs',
    'output\ui-audit',
    'crypto\takt-mls\target'
)

$removedBytes = 0L
$removedCount = 0
$failures = [Collections.Generic.List[string]]::new()

function Remove-CacheDirectory {
    param([Parameter(Mandatory = $true)][string]$Path)

    try {
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
        return
    }
    catch {
        # Pytest can create a protected root whose children are still removable
        # by their owner. Empty it from the deepest entry upward, then retry the
        # root instead of leaving a small cache to fail every native release.
        $children = @(Get-ChildItem -LiteralPath $Path -Force -Recurse -ErrorAction Stop |
            Sort-Object { $_.FullName.Length } -Descending)
        foreach ($child in $children) {
            Remove-Item -LiteralPath $child.FullName -Force -ErrorAction Stop
        }
        Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
    }
}

foreach ($relativePath in $cachePaths) {
    $candidate = [IO.Path]::GetFullPath((Join-Path $repoRoot $relativePath))
    if (-not ($candidate + [IO.Path]::DirectorySeparatorChar).StartsWith(
        $repoPrefix,
        [StringComparison]::OrdinalIgnoreCase
    )) {
        throw "Refusing to clean a path outside the repository: $candidate"
    }
    if ($preservedReceiptDirectory -and $candidate.Equals($preservedReceiptDirectory, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Host "Skipping shared release receipt directory: $candidate"
        continue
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
        try {
            Remove-CacheDirectory -Path $resolved
            $removedBytes += $size
            $removedCount += 1
        }
        catch {
            # A single pytest directory can carry an owner-only ACL on Windows.
            # Continue with large Rust/Gradle caches instead of abandoning the
            # whole cleanup, but still fail at the end so the residue is visible.
            $failures.Add("$resolved`: $($_.Exception.Message)")
        }
    }
}

Write-Host ('Removed {0} cache directories ({1:N2} GiB).' -f $removedCount, ($removedBytes / 1GB))
if ($failures.Count -gt 0) {
    throw ("Could not remove {0} cache director{1}:`n{2}" -f
        $failures.Count,
        $(if ($failures.Count -eq 1) { 'y' } else { 'ies' }),
        ($failures -join "`n"))
}
