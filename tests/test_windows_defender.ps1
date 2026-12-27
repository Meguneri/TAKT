# Isolated PowerShell contract tests. The real scanner is never invoked.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/check-windows-defender.ps1')
. (Join-Path $PSScriptRoot '../scripts/windows-publisher.ps1')
$directory = Join-Path ([IO.Path]::GetTempPath()) ('takt-scan-test-' + [Guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($directory)
$setup = Join-Path $directory 'Takt-0.8.210-windows-x64-setup.exe'
$program = Join-Path $directory 'takt.exe'
$script:mockSignature = 'NotSigned'
$script:scanCount = 0
$script:outdated = $false
$script:substitution = $false
$script:active = $false
$script:newFinding = $false
$script:failed = $false
$script:versionChange = $false
$script:initialCount = 0

function Get-AuthenticodeSignature {
    [CmdletBinding()]
    param([string]$LiteralPath)
    [PSCustomObject]@{ Status=$script:mockSignature; SignerCertificate='mock'; TimeStamperCertificate=($script:mockSignature -eq 'Valid') }
}
function Get-TaktCertificateDigest($Certificate) { 'a'*64 }
function Get-MpComputerStatus {
    [CmdletBinding()]
    param()
    $number = if ($script:versionChange -and $script:initialCount -ne $script:scanCount) { '1.2.3.5' } else { '1.2.3.4' }
    [PSCustomObject]@{
        AMServiceEnabled=$true
        AntivirusEnabled=$true
        RealTimeProtectionEnabled=$true
        DefenderSignaturesOutOfDate=$script:outdated
        AntivirusSignatureLastUpdated=[DateTime]::UtcNow.AddMinutes(-25)
        AntivirusSignatureVersion=$number
    }
}
function Get-MpThreat {
    [CmdletBinding()]
    param()
    [PSCustomObject]@{IsActive=$script:active;Resources=@("file:_$program");ThreatName='simulated alert'}
}
function Get-MpThreatDetection {
    [CmdletBinding()]
    param()
    $when = if ($script:newFinding) { [DateTime]::UtcNow } else { [DateTime]::UtcNow.AddDays(-20) }
    [PSCustomObject]@{ InitialDetectionTime=$when; ActionSuccess=$true; Resources=@("containerfile:_$setup","file:_$program") }
    [PSCustomObject]@{ InitialDetectionTime=[DateTime]::UtcNow; Resources=@('file:_unrelated') }
}
function Invoke-TaktDefenderFileScan([string]$FilePath) {
    $script:scanCount++
    if ($script:failed) { throw 'Mock scan failed' }
    if ($script:substitution -and $FilePath -eq $program) {
        [IO.File]::AppendAllText($setup,'replaced')
    }
}
function Confirm-TaktFailure([scriptblock]$Action,[string]$Contains) {
    try { $null = & $Action } catch {
        if ($_.Exception.Message -notlike ('*'+$Contains+'*')) { throw }
        return
    }
    throw "Expected failure for $Contains"
}
try {
    [IO.File]::WriteAllText($setup,'synthetic installer metadata only')
    [IO.File]::WriteAllText($program,'synthetic program metadata only')
    $items = @{
        Installer=$setup
        Executable=$program
        InstallerSHA256=(Get-FileHash -LiteralPath $setup).Hash
        ExecutableSHA256=(Get-FileHash -LiteralPath $program).Hash
    }
    $report = Invoke-TaktWindowsFileCheck @items -MetadataOnly
    if ($report.scan -ne 'NotRun' -or $report.defender -or $script:scanCount) { throw 'Metadata is not a scan.' }
    $report = Invoke-TaktWindowsFileCheck @items
    if ($report.files.Count -ne 2 -or $report.scan -ne 'NoMatchingDetection' -or $script:scanCount -ne 2) {
        throw 'Missing scans or result'
    }
    $json = $report | ConvertTo-Json -Depth 6
    if ($json -match 'takt-scan-test-|simulated alert|unrelated|containerfile') { throw 'Private details in report.' }
    if ($report.files[1].authenticode -ne 'NotSigned' -or -not $report.files[1].matchesExpectedHash) {
        throw 'Unexpected file attestation'
    }
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck -Executable $program -ExecutableSHA256 ('f'*64) } 'mismatch'
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck -Executable $setup } 'actual takt.exe'
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck -Installer $program } 'Takt setup'
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items -PublisherCertificateSHA256 ('a'*64) } 'certificate'
    $script:mockSignature = 'HashMismatch'
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'Authenticode'
    $script:mockSignature = 'Valid'
    $signed = Invoke-TaktWindowsFileCheck @items -PublisherCertificateSHA256 ('a'*64)
    if (-not $signed.files[0].timestamped -or $signed.files[0].certificateSHA256 -ne ('a'*64)) { throw 'Certificate not compared.' }
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items -PublisherCertificateSHA256 ('b'*64) } 'certificate'
    $script:mockSignature = 'NotSigned'
    $script:outdated = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'security intelligence'
    $script:outdated = $false
    $script:active = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'matching threat'
    $script:active = $false
    $script:newFinding = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'matching threat'
    $script:newFinding = $false
    $script:failed = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'Mock scan failed'
    $script:failed = $false
    $script:initialCount = $script:scanCount
    $script:versionChange = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'definitions changed'
    $script:versionChange = $false
    $script:substitution = $true
    Confirm-TaktFailure { Invoke-TaktWindowsFileCheck @items } 'file changed'
    if ($null -ne (Resolve-TaktWindowsPublisher -Unsigned $false)) { throw 'Unexpected publisher default.' }
    $thumb = 'c'*40
    $url = 'https://timestamp.example/tsa'
    Confirm-TaktFailure { Resolve-TaktWindowsPublisher $thumb $url $true } 'Unsigned'
    Confirm-TaktFailure { Resolve-TaktWindowsPublisher 'wrong' $url $false } 'thumbprint'
    foreach ($bad in @('','http://timestamp.example','https://name:secret@timestamp.example','https://timestamp.example/path?token=xxx','https://timestamp.example/#skip')) {
        Confirm-TaktFailure { Resolve-TaktWindowsPublisher $thumb $bad $false } 'timestamp URL'
    }
    # Mock only the certificate store, never calling SignTool or a timestamp server.
    function Get-ChildItem {
        [CmdletBinding()]
        param([string]$LiteralPath,[switch]$CodeSigningCert)
        if (-not $CodeSigningCert -or $LiteralPath -ne 'Cert:\CurrentUser\My') { throw 'Unexpected certificate query.' }
        [PSCustomObject]@{
            RawData = [byte[]](12,34,56)
            Thumbprint = 'c'*40
            NotBefore = [DateTime]::Now.AddDays(-1)
            NotAfter = [DateTime]::Now.AddDays(1)
            HasPrivateKey = $true
        }
    }
    Confirm-TaktFailure { Resolve-TaktWindowsPublisher ('d'*40) $url $false } 'current code-signing'
    $signer = Resolve-TaktWindowsPublisher $thumb $url $false
    if ($signer.digest.Length -ne 64 -or $signer.config.digestAlgorithm -ne 'sha256' -or
        -not $signer.config.tsp -or $signer.config.certificateThumbprint -ne $thumb -or
        $signer.config.timestampUrl -ne $url) { throw 'Unexpected publisher configuration.' }
    Write-Output 'Defender and publisher workflow checks passed on simulated inputs.'
} finally {
    # Only the two test fixtures created above.
    [IO.File]::Delete($setup)
    [IO.File]::Delete($program)
    [IO.Directory]::Delete($directory)
}
