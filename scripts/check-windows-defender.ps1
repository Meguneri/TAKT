# Windows PowerShell 5.1 / PowerShell 7 on Windows.
# No installs, exclusions, policy changes, uploads or launches of the inputs.
# Existing Microsoft Defender protection and remediation policies apply.
[CmdletBinding()]
param(
    [string]$Installer,
    [string]$Executable,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$InstallerSHA256,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExecutableSHA256,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$PublisherCertificateSHA256,
    [switch]$MetadataOnly
)

function Get-TaktDefenderState {
    $status = Get-MpComputerStatus -ErrorAction Stop
    if (-not ($status.AMServiceEnabled -and $status.AntivirusEnabled -and $status.RealTimeProtectionEnabled)) {
        throw 'Microsoft Defender is not active. No scan can be confirmed.'
    }
    if ($status.DefenderSignaturesOutOfDate -ne $false -or -not $status.AntivirusSignatureLastUpdated -or
        $status.AntivirusSignatureVersion -notmatch '^\d+(\.\d+){2,4}$') {
        throw 'Update Microsoft Defender security intelligence before checking the files.'
    }
    [PSCustomObject]@{
        version = [string]$status.AntivirusSignatureVersion
        updated = ([DateTime]$status.AntivirusSignatureLastUpdated).ToUniversalTime().ToString('o')
    }
}

function Get-TaktCertificateDigest([System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash($Certificate.RawData)).Replace('-','').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Read-TaktFileIdentity([string]$Role,[string]$Path,[string]$Expected,[string]$Publisher) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item.PSIsContainer -or $item.Extension -ne '.exe' -or $item.Length -eq 0 -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.FullName.StartsWith('\\')) {
        throw "$Role must be a local executable file."
    }
    if ($Role -eq 'executable' -and $item.Name -ne 'takt.exe') {
        throw 'Expected the actual takt.exe.'
    }
    if ($Role -eq 'installer' -and $item.Name -notmatch 'setup(?: \(\d+\))?\.exe$') {
        throw 'Expected the Takt setup file.'
    }
    $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    if ($Expected -and $hash -ne $Expected) { throw "$Role SHA-256 mismatch. Stop distribution." }
    $signature = Get-AuthenticodeSignature -LiteralPath $item.FullName -ErrorAction Stop
    $auth = [string]$signature.Status
    if ($auth -notin @('Valid','NotSigned')) {
        throw "$Role Authenticode verification failed. Stop distribution."
    }
    $digest = $null
    if ($auth -eq 'Valid') {
        if (-not $signature.SignerCertificate) { throw "$Role signing certificate is missing." }
        $digest = Get-TaktCertificateDigest $signature.SignerCertificate
    }
    if ($Publisher -and $digest -ne $Publisher) { throw "$Role publisher certificate does not match." }
    [PSCustomObject]@{
        path = $item.FullName
        summary = [PSCustomObject][ordered]@{
            role = $Role
            sha256 = $hash
            bytes = $item.Length
            matchesExpectedHash = [bool]$Expected
            authenticode = $auth
            certificateSHA256 = $digest
            timestamped = [bool]$signature.TimeStamperCertificate
        }
    }
}

function Test-TaktDefenderResource([string[]]$Resources,[string]$FilePath) {
    foreach ($resource in $Resources) {
        if ($resource.IndexOf($FilePath,[StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
    }
    return $false
}

function Invoke-TaktDefenderFileScan([string]$FilePath) {
    $scanner = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Windows Defender\MpCmdRun.exe'
    if (-not (Test-Path -LiteralPath $scanner -PathType Leaf)) { throw 'Microsoft Defender scanner unavailable.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $scanner -ErrorAction Stop
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') {
        throw 'The Microsoft Defender scanner could not be authenticated.'
    }
    # Wait for the custom scan to finish. Its exit status alone can also mean
    # successful remediation, so the caller additionally verifies history,
    # active threats and the file bytes after both scans.
    & $scanner -Scan -ScanType 3 -File $FilePath *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Microsoft Defender flagged a file or the scan failed.' }
}

function Invoke-TaktWindowsFileCheck {
    [CmdletBinding()]
    param(
        [string]$Installer,
        [string]$Executable,
        [string]$InstallerSHA256,
        [string]$ExecutableSHA256,
        [string]$PublisherCertificateSHA256,
        [switch]$MetadataOnly
    )
    $ErrorActionPreference = 'Stop'
    if (-not ($Installer -or $Executable)) { throw 'Specify -Installer and/or -Executable.' }
    if (($InstallerSHA256 -and -not $Installer) -or ($ExecutableSHA256 -and -not $Executable)) {
        throw 'A checksum must have a matching file.'
    }
    $start = [DateTime]::UtcNow.AddSeconds(-2)
    $defender = $null
    $result = 'NotRun'
    if (-not $MetadataOnly) { $defender = Get-TaktDefenderState }
    $files = @(
        if ($Installer) { Read-TaktFileIdentity 'installer' $Installer $InstallerSHA256 $PublisherCertificateSHA256 }
        if ($Executable) { Read-TaktFileIdentity 'executable' $Executable $ExecutableSHA256 $PublisherCertificateSHA256 }
    )
    if (-not $MetadataOnly) {
        foreach ($file in $files) { Invoke-TaktDefenderFileScan $file.path }
        $latest = Get-TaktDefenderState
        if ($latest.version -ne $defender.version) {
            throw 'Defender definitions changed during the scan. Repeat the check.'
        }
        $active = @(Get-MpThreat -ErrorAction Stop | Where-Object { $_.IsActive })
        $new = @(Get-MpThreatDetection -ErrorAction Stop | Where-Object {
            -not $_.InitialDetectionTime -or ([DateTime]$_.InitialDetectionTime).ToUniversalTime() -ge $start
        })
        foreach ($file in $files) {
            foreach ($hit in @($active + $new)) {
                if (Test-TaktDefenderResource $hit.Resources $file.path) {
                    throw 'Defender reported a matching threat. Stop distribution and review Protection History.'
                }
            }
            $remaining = (Get-FileHash -LiteralPath $file.path -Algorithm SHA256 -ErrorAction Stop).Hash
            if ($remaining -ne $file.summary.sha256) { throw 'A file changed during the scan. Stop distribution.' }
        }
        $result = 'NoMatchingDetection'
    }
    [PSCustomObject][ordered]@{
        checkedAtUtc = [DateTime]::UtcNow.ToString('o')
        scan = $result
        defender = $defender
        files = @($files | ForEach-Object { $_.summary })
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        Invoke-TaktWindowsFileCheck @PSBoundParameters | ConvertTo-Json -Depth 5
    } catch {
        # Suppress raw filesystem paths, Defender records and host errors.
        if ($_.Exception -is [System.Management.Automation.RuntimeException] -and
            $_.FullyQualifiedErrorId -eq $_.Exception.Message) {
            throw $_.Exception.Message
        }
        throw 'Windows check incomplete. Verify the files, Defender status and access to Protection History locally.'
    }
}
