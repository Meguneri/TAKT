# Shared by the Windows host builders. No signing material belongs here.
function Get-TaktSha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $digest = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-', '') }
    finally { $digest.Dispose(); $stream.Dispose() }
}

function Test-TaktAndroidLinkFailure([string]$Log, [string]$RustTarget, [string]$Abi) {
    # cargo-mobile enters symlink_libs only after compile_lib succeeds.
    # Cargo may decorate the profile name with terminal links and colors.
    $text = $Log -replace '\x1b\[[0-?]*[ -/]*[@-~]', '' -replace '[\\/]+', '/'
    if ($text -match 'error\[E\d+\]|could not compile') { return $false }
    $src = '/' + [regex]::Escape($RustTarget) + '/release/libtakt_lib\.so'
    $dst = '/jniLibs/' + [regex]::Escape($Abi) + '/libtakt_lib\.so'
    return ($text -match 'symlinking lib|Finished .release. profile' -and
        $text -match "(?s)Failed to create a symbolic link from .*?$src.*?$dst" -and
        $text -match 'Creation symbolic link is not allowed|SeCreateSymbolicLinkPrivilege')
}

function ConvertTo-TaktReleaseTime($passedAtValue) {
    # ConvertFrom-Json can return a string or a date depending on the host.
    if ($passedAtValue -is [DateTimeOffset]) { return $passedAtValue }
    if ($passedAtValue -is [DateTime]) { return [DateTimeOffset]$passedAtValue }
    return [DateTimeOffset]::Parse(
        [string]$passedAtValue,
        [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind
    )
}

function Initialize-TaktReleaseGate([string]$RepoRoot, [string]$Version, [string]$ReleaseGateReceipt) {
    # Only the proof for this invocation can authorize reuse. Keep build logs
    # off the return pipeline so a line of output cannot be mistaken for true.
    Remove-Item Env:TAKT_VERIFIED_RELEASE_RECEIPT -ErrorAction SilentlyContinue
    if (-not $ReleaseGateReceipt) {
        $candidate = Join-Path $RepoRoot ('.build-temp\gate-' + [Guid]::NewGuid().ToString('N') + '.json')
        & node (Join-Path $RepoRoot 'scripts\check-release.mjs') --receipt-if-clean $candidate | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Release checks failed. Native packaging stopped.' }
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $false }
        $ReleaseGateReceipt = $candidate
    }
    $receiptRoot = [IO.Path]::GetFullPath((Join-Path $RepoRoot '.build-temp'))
    $receiptPath = [IO.Path]::GetFullPath($ReleaseGateReceipt)
    if (-not $receiptPath.StartsWith($receiptRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Release gate receipt must be inside the repository .build-temp directory.'
    }
    $receipt = Get-Content -Raw -LiteralPath $receiptPath -ErrorAction Stop | ConvertFrom-Json
    $passedAt = ConvertTo-TaktReleaseTime $receipt.passedAt
    $receiptAge = [DateTimeOffset]::UtcNow - $passedAt.ToUniversalTime()
    if ($receipt.schema -ne 1 -or [string]$receipt.version -ne $Version -or
        $receipt.nativeTests -isnot [bool] -or $receipt.nativeTests -ne $true -or
        $receiptAge.TotalMinutes -gt 60 -or $receiptAge.TotalMinutes -lt -5) {
        throw 'Release gate receipt is stale or does not match this version.'
    }
    $currentCommit = (& git -C $RepoRoot rev-parse HEAD | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $currentCommit -or $receipt.commit -cne $currentCommit) {
        throw 'Release gate receipt does not match this commit.'
    }
    # The native frontend also checks every untracked input before packaging.
    $trackedStatus = (& git -C $RepoRoot status --porcelain --untracked-files=no | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $trackedStatus) { throw 'Release gate receipt requires a clean tracked working tree.' }
    $env:TAKT_VERIFIED_RELEASE_RECEIPT = $receiptPath
    Write-Host "Verified release gate receipt for $currentCommit."
    return $true
}
