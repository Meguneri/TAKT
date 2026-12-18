# Build only. Existing per-platform scripts validate the receipt and sign locally.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$receipt = Join-Path $root ('.build-temp\release-' + [guid]::NewGuid() + '.json')
$previous = $env:TAKT_RELEASE_RECEIPT
$verified = $env:TAKT_VERIFIED_RELEASE_RECEIPT
try {
    Remove-Item Env:TAKT_VERIFIED_RELEASE_RECEIPT -ErrorAction SilentlyContinue
    $env:TAKT_RELEASE_RECEIPT = $receipt
    & node (Join-Path $PSScriptRoot 'check-release.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Shared release checks failed.' }
    $env:TAKT_RELEASE_RECEIPT = $previous
    # Both builders write the same native frontend directory. Keep them sequential.
    foreach ($builder in 'build-windows.ps1','build-android-release.ps1') {
        & (Join-Path $PSScriptRoot $builder) -ReleaseGateReceipt $receipt
        if ($LASTEXITCODE -ne 0) { throw "$builder failed." }
    }
} finally {
    $env:TAKT_RELEASE_RECEIPT = $previous
    $env:TAKT_VERIFIED_RELEASE_RECEIPT = $verified
}
