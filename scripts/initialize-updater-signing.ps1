param(
    [string]$SigningDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\signing')
)

$ErrorActionPreference = 'Stop'

function Protect-SigningDirectory([string]$Path) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    & $icacls $Path /inheritance:r /grant:r "*$identity`:(OI)(CI)F" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $Path." }
    Get-ChildItem -LiteralPath $Path -File -Force | ForEach-Object {
        & $icacls $_.FullName /inheritance:r /grant:r "*$identity`:F" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $($_.FullName)." }
    }
}

$privateKeyPath = Join-Path $SigningDirectory 'takt-updater.key'
$publicKeyPath = "$privateKeyPath.pub"
$credentialPath = Join-Path $SigningDirectory 'takt-updater-signing.xml'
$recoveryPath = Join-Path $SigningDirectory 'takt-updater-recovery.txt'
$metadataPath = Join-Path $SigningDirectory 'takt-updater-signing.json'
$protectedPaths = @($privateKeyPath, $publicKeyPath, $credentialPath, $recoveryPath, $metadataPath)
if ($protectedPaths | Where-Object { Test-Path -LiteralPath $_ }) {
    throw "Updater signing material already exists in $SigningDirectory. Refusing to replace the update identity."
}

$cargo = Get-Command cargo.exe -ErrorAction SilentlyContinue
if (-not $cargo) { throw 'Cargo is not installed or is missing from PATH.' }

New-Item -ItemType Directory -Path $SigningDirectory -Force | Out-Null
Protect-SigningDirectory $SigningDirectory
$randomBytes = New-Object byte[] 48
$generator = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $generator.GetBytes($randomBytes) }
finally { $generator.Dispose() }
$password = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')

try {
    & $cargo.Source tauri signer generate --ci --password $password --write-keys $privateKeyPath
    if ($LASTEXITCODE -ne 0) { throw "Tauri updater signer failed with exit code $LASTEXITCODE." }
    if (-not (Test-Path -LiteralPath $privateKeyPath -PathType Leaf) -or
        -not (Test-Path -LiteralPath $publicKeyPath -PathType Leaf)) {
        throw 'Tauri did not create both updater signing keys.'
    }

    [PSCredential]::new('takt-updater', (ConvertTo-SecureString $password -AsPlainText -Force)) |
        Export-Clixml -LiteralPath $credentialPath
    $publicKey = (Get-Content -LiteralPath $publicKeyPath -Raw -Encoding UTF8).Trim()
    try {
        $decodedPublicKey = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($publicKey))
    }
    catch {
        throw 'The generated updater public key is not valid base64.'
    }
    if ($decodedPublicKey -notmatch '^untrusted comment: minisign public key:') {
        throw 'The generated updater public key has an unexpected format.'
    }
    [ordered]@{
        createdAt = [DateTime]::UtcNow.ToString('o')
        privateKey = [IO.Path]::GetFileName($privateKeyPath)
        publicKey = $publicKey
        algorithm = 'minisign'
    } | ConvertTo-Json | Set-Content -LiteralPath $metadataPath -Encoding UTF8
    @(
        'TAKT DESKTOP UPDATER KEY — CONFIDENTIAL RECOVERY COPY'
        'Anyone with this private key and password can publish trusted desktop updates.'
        "Private key: $privateKeyPath"
        "Password: $password"
        'Back up the private key and this password in an encrypted password manager or offline vault.'
    ) | Set-Content -LiteralPath $recoveryPath -Encoding UTF8
}
catch {
    $protectedPaths | Where-Object { Test-Path -LiteralPath $_ } |
        ForEach-Object { Remove-Item -LiteralPath $_ -Force }
    throw
}
finally {
    $password = $null
}

Protect-SigningDirectory $SigningDirectory
Write-Host "Signing directory: $SigningDirectory"
Write-Host "Private key: $privateKeyPath"
Write-Host "Public key: $publicKeyPath"
Write-Host "Recovery copy: $recoveryPath"
Write-Warning 'Back up the updater private key and recovery copy. Losing them prevents seamless desktop updates.'
