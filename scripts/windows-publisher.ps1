# Optional Windows publisher identity. The private key stays in the Windows
# certificate provider. The Tauri updater still signs the completed setup file.
function Resolve-TaktWindowsPublisher {
    param(
        [string]$Thumbprint,
        [string]$TimestampUrl,
        [bool]$Unsigned
    )
    if (-not $Thumbprint -and -not $TimestampUrl) { return $null }
    if ($Unsigned) { throw 'Unsigned CI builds cannot request a publisher identity.' }
    if ($Thumbprint -notmatch '^[A-Fa-f0-9]{40}$') { throw 'Specify the code-signing certificate thumbprint.' }
    $timestamp = $null
    if (-not [Uri]::TryCreate($TimestampUrl,[UriKind]::Absolute,[ref]$timestamp) -or
        -not $timestamp.IsWellFormedOriginalString() -or $timestamp.Scheme -ne 'https' -or
        -not $timestamp.Host -or $timestamp.UserInfo -or $timestamp.Query -or $timestamp.Fragment) {
        throw 'Specify the HTTPS RFC 3161 timestamp URL from your certificate provider without credentials or query parameters.'
    }
    $current = Get-Date
    $certificates = @(Get-ChildItem -LiteralPath 'Cert:\CurrentUser\My' -CodeSigningCert -ErrorAction Stop |
        Where-Object { $_.Thumbprint -eq $Thumbprint -and $_.HasPrivateKey -and
            $_.NotBefore -le $current -and $_.NotAfter -gt $current })
    if ($certificates.Count -ne 1) { throw 'Choose one current code-signing certificate with an accessible private key.' }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash($certificates[0].RawData)).Replace('-','').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
    return [PSCustomObject]@{
        digest = $digest
        config = [ordered]@{
            certificateThumbprint = $Thumbprint.ToUpperInvariant()
            digestAlgorithm = 'sha256'
            timestampUrl = $timestamp.AbsoluteUri
            tsp = $true
        }
    }
}
