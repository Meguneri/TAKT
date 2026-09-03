param(
    [ValidatePattern('^https://[^/#?]+(?::[0-9]+)?$')]
    [string]$BaseUrl = 'https://151.243.181.177',

    [string]$DistributionDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\distribution')
)

$ErrorActionPreference = 'Stop'

function Protect-DistributionDirectory([string]$Path) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    $directoryGrant = "*$identity`:(OI)(CI)F"
    $fileGrant = "*$identity`:F"
    & $icacls $Path /inheritance:r /grant:r $directoryGrant | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $Path." }
    Get-ChildItem -LiteralPath $Path -File -Force | ForEach-Object {
        & $icacls $_.FullName /inheritance:r /grant:r $fileGrant | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $($_.FullName)." }
    }
}

$linkPath = Join-Path $DistributionDirectory 'private-download-link.txt'
$environmentPath = Join-Path $DistributionDirectory 'private-download-token-hash.env'
$metadataPath = Join-Path $DistributionDirectory 'private-download-metadata.json'
$existingPaths = @($linkPath, $environmentPath, $metadataPath) | Where-Object { Test-Path -LiteralPath $_ }
if ($existingPaths.Count -gt 0) {
    throw "Private download identity already exists in $DistributionDirectory. Refusing to rotate the active link implicitly."
}

New-Item -ItemType Directory -Path $DistributionDirectory -Force | Out-Null
Protect-DistributionDirectory $DistributionDirectory

$randomBytes = New-Object byte[] 36
$randomGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $randomGenerator.GetBytes($randomBytes) }
finally { $randomGenerator.Dispose() }
$token = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$tokenBytes = [Text.Encoding]::UTF8.GetBytes($token)
$sha256 = [Security.Cryptography.SHA256]::Create()
try { $tokenHashBytes = $sha256.ComputeHash($tokenBytes) }
finally { $sha256.Dispose() }
$tokenHash = ([BitConverter]::ToString($tokenHashBytes)).Replace('-', '').ToLowerInvariant()
$privateLink = "$($BaseUrl.TrimEnd('/'))/downloads#$token"

$privateLink | Set-Content -LiteralPath $linkPath -Encoding UTF8 -NoNewline
"TAKT_PRIVATE_DOWNLOAD_TOKEN_HASH=$tokenHash" | Set-Content -LiteralPath $environmentPath -Encoding ASCII -NoNewline
[ordered]@{
    baseUrl = $BaseUrl.TrimEnd('/')
    tokenSha256 = $tokenHash
    createdAt = [DateTime]::UtcNow.ToString('o')
    linkFile = [IO.Path]::GetFileName($linkPath)
} | ConvertTo-Json | Set-Content -LiteralPath $metadataPath -Encoding UTF8

$token = $null
$tokenBytes = $null
$tokenHashBytes = $null
$privateLink = $null
Protect-DistributionDirectory $DistributionDirectory

Write-Host "Private link: $linkPath"
Write-Host "Server environment: $environmentPath"
Write-Host "Token SHA-256: $tokenHash"
Write-Warning 'The link is a bearer secret. Share it only with people who should be able to download the apps.'
