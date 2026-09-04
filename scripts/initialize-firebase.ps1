param(
    [Parameter(Mandatory = $true)]
    [string]$AndroidConfigPath,
    [Parameter(Mandatory = $true)]
    [string]$ServiceAccountPath,
    [string]$DestinationDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\firebase')
)

$ErrorActionPreference = 'Stop'

function Protect-Directory([string]$Path) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    & $icacls $Path /inheritance:r /grant:r "*$identity`:(OI)(CI)F" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $Path." }
    Get-ChildItem -LiteralPath $Path -File -Force | ForEach-Object {
        & $icacls $_.FullName /inheritance:r /grant:r "*$identity`:F" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $($_.FullName)." }
    }
}

$androidSource = (Resolve-Path -LiteralPath $AndroidConfigPath -ErrorAction Stop).Path
$serviceSource = (Resolve-Path -LiteralPath $ServiceAccountPath -ErrorAction Stop).Path
$android = Get-Content -Raw -LiteralPath $androidSource | ConvertFrom-Json
$service = Get-Content -Raw -LiteralPath $serviceSource | ConvertFrom-Json
$androidClient = @($android.client) | Where-Object {
    $_.client_info.android_client_info.package_name -eq 'chat.meguneri.takt'
} | Select-Object -First 1
if (-not $androidClient) { throw 'google-services.json does not contain Android app chat.meguneri.takt.' }
$androidProject = [string]$android.project_info.project_id
$serviceProject = [string]$service.project_id
if (-not $androidProject -or $androidProject -ne $serviceProject) {
    throw 'The Android config and service account belong to different Firebase projects.'
}
if ([string]$service.type -ne 'service_account' -or -not [string]$service.client_email -or -not [string]$service.private_key) {
    throw 'The server file is not a valid Firebase service-account JSON document.'
}

New-Item -ItemType Directory -Path $DestinationDirectory -Force | Out-Null
Protect-Directory $DestinationDirectory
$androidDestination = Join-Path $DestinationDirectory 'google-services.json'
$serviceDestination = Join-Path $DestinationDirectory 'takt-firebase-service-account.json'
$environmentDestination = Join-Path $DestinationDirectory 'takt-firebase-service-account.env'
Copy-Item -LiteralPath $androidSource -Destination $androidDestination -Force
Copy-Item -LiteralPath $serviceSource -Destination $serviceDestination -Force
$encodedService = [Convert]::ToBase64String([IO.File]::ReadAllBytes($serviceDestination))
[IO.File]::WriteAllText(
    $environmentDestination,
    "TAKT_FCM_SERVICE_ACCOUNT_B64=$encodedService`n",
    [Text.UTF8Encoding]::new($false)
)
Protect-Directory $DestinationDirectory

Write-Host "Firebase Android config stored in $androidDestination"
Write-Host "Protected server environment fragment stored in $environmentDestination"
Write-Host "Firebase project: $androidProject"
