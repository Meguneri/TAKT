param(
    [Parameter(Mandatory=$true)][string]$Ssh,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$')][string]$Target,
    [Parameter(Mandatory=$true)][string]$KeyPath,
    [ValidateSet('audit', 'server', 'apps', 'macos')][string]$Mode = 'audit',
    [long]$TransferBytes = 0,
    [long]$SourceBytes = 0,
    [long]$TargetSchema = 0,
    [long]$PackageBytes = 0
)

$ErrorActionPreference = 'Stop'
$probe = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'vps_storage.py') -Encoding ASCII -Raw
# Keep variable-size input on stdin, including on Windows PowerShell 5.1.
$command = "python3 -I - --docker --profile $Mode --transfer-bytes $TransferBytes --source-bytes $SourceBytes --package-bytes $PackageBytes --target-schema $TargetSchema"
$output = $probe | & $Ssh -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes -i $KeyPath -o IdentitiesOnly=yes -o PreferredAuthentications=publickey $Target $command
$status = $LASTEXITCODE
if (-not $output) { throw 'No VPS storage report. Nothing uploaded.' }
$report = ($output -join "`n") | ConvertFrom-Json
foreach ($volume in $report.capacity.volumes) {
    Write-Host "TAKT_PREFLIGHT available=$($volume.available) required=$($volume.required) reserve=$($volume.reserve)"
}
if ($status -ne 0 -or $report.ok -ne $true -or $report.profile -ne $Mode -or -not $report.capacity.volumes) {
    throw "VPS storage check failed ($($report.alerts -join ', ')). Nothing uploaded."
}
Write-Host "TAKT_PREFLIGHT_OK profile=$Mode schema=$($report.schema)"
