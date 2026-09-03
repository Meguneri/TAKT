param(
    [string]$SigningDirectory = (Join-Path $env:LOCALAPPDATA 'Takt\signing')
)

$ErrorActionPreference = 'Stop'

function Use-UserEnvironmentVariable([string]$Name) {
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if (-not $value) {
        $value = [Environment]::GetEnvironmentVariable($Name, 'User')
        if ($value) { [Environment]::SetEnvironmentVariable($Name, $value, 'Process') }
    }
    return $value
}

function Protect-SigningDirectory([string]$Path) {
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

$javaHome = Use-UserEnvironmentVariable 'JAVA_HOME'
$keytool = if ($javaHome) { Join-Path $javaHome 'bin\keytool.exe' } else { '' }
if (-not $keytool -or -not (Test-Path -LiteralPath $keytool -PathType Leaf)) {
    throw 'JAVA_HOME does not point to a JDK with keytool.exe.'
}

$keyStorePath = Join-Path $SigningDirectory 'takt-android-release.p12'
$credentialPath = Join-Path $SigningDirectory 'takt-android-signing.xml'
$recoveryPath = Join-Path $SigningDirectory 'takt-android-recovery.txt'
$certificatePath = Join-Path $SigningDirectory 'takt-android-release-cert.pem'
$metadataPath = Join-Path $SigningDirectory 'takt-android-signing.json'
$protectedPaths = @($keyStorePath, $credentialPath, $recoveryPath, $certificatePath, $metadataPath)
$existingPaths = @($protectedPaths | Where-Object { Test-Path -LiteralPath $_ })
$resumePartial = $existingPaths.Count -gt 0 `
    -and (Test-Path -LiteralPath $keyStorePath -PathType Leaf) `
    -and (Test-Path -LiteralPath $credentialPath -PathType Leaf) `
    -and (Test-Path -LiteralPath $certificatePath -PathType Leaf) `
    -and -not (Test-Path -LiteralPath $metadataPath) `
    -and -not (Test-Path -LiteralPath $recoveryPath)
if ($existingPaths.Count -gt 0 -and -not $resumePartial) {
    throw "Android signing material already exists in $SigningDirectory. Refusing to replace the app identity."
}

New-Item -ItemType Directory -Path $SigningDirectory -Force | Out-Null
Protect-SigningDirectory $SigningDirectory

$password = $null
$alias = 'takt'
if ($resumePartial) {
    $credential = Import-Clixml -LiteralPath $credentialPath
    $alias = $credential.UserName
    $password = $credential.GetNetworkCredential().Password
}
else {
    $randomBytes = New-Object byte[] 36
    $randomGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $randomGenerator.GetBytes($randomBytes) }
    finally { $randomGenerator.Dispose() }
    $password = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}
if (-not $alias -or -not $password) { throw 'Could not create or recover the Android signing credential.' }
$env:TAKT_ANDROID_KEY_PASSWORD = $password
try {
    if (-not $resumePartial) {
        & $keytool -genkeypair -noprompt `
            -alias $alias `
            -keyalg RSA `
            -keysize 4096 `
            -sigalg SHA256withRSA `
            -validity 36500 `
            -dname 'CN=Takt Android, OU=Release, O=Aestryon, C=RU' `
            -keystore $keyStorePath `
            -storetype PKCS12 `
            -storepass:env TAKT_ANDROID_KEY_PASSWORD `
            -keypass:env TAKT_ANDROID_KEY_PASSWORD
        if ($LASTEXITCODE -ne 0) { throw "keytool failed with exit code $LASTEXITCODE." }

        & $keytool -exportcert -rfc `
            -alias $alias `
            -keystore $keyStorePath `
            -storepass:env TAKT_ANDROID_KEY_PASSWORD `
            -file $certificatePath
        if ($LASTEXITCODE -ne 0) { throw "Could not export the public signing certificate (exit $LASTEXITCODE)." }

        $credential = [PSCredential]::new(
            $alias,
            (ConvertTo-SecureString $password -AsPlainText -Force)
        )
        $credential | Export-Clixml -LiteralPath $credentialPath
    }

    $keyDetails = & $keytool -list -v `
        -alias $alias `
        -keystore $keyStorePath `
        -storepass:env TAKT_ANDROID_KEY_PASSWORD 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Could not verify the Android signing key (exit $LASTEXITCODE)." }
    $fingerprintMatch = [regex]::Match(($keyDetails | Out-String), 'SHA256:\s*([0-9A-F:]+)', 'IgnoreCase')
    if (-not $fingerprintMatch.Success) { throw 'Could not read the signing certificate SHA-256 fingerprint.' }
    $fingerprint = $fingerprintMatch.Groups[1].Value.Replace(':', '').ToUpperInvariant()
    [ordered]@{
        alias = $alias
        certificateSha256 = $fingerprint
        createdAt = [DateTime]::UtcNow.ToString('o')
        keyStore = [IO.Path]::GetFileName($keyStorePath)
        keyAlgorithm = 'RSA-4096'
        validityDays = 36500
    } | ConvertTo-Json | Set-Content -LiteralPath $metadataPath -Encoding UTF8

    @(
        'TAKT ANDROID RELEASE KEY — CONFIDENTIAL RECOVERY COPY'
        'Anyone with this file and the keystore can publish app updates.'
        "Keystore: $keyStorePath"
        "Alias: $alias"
        "Password: $password"
        "Certificate SHA-256: $fingerprint"
        'Back up the keystore and this password in an encrypted password manager or offline vault.'
    ) | Set-Content -LiteralPath $recoveryPath -Encoding UTF8
}
finally {
    Remove-Item Env:TAKT_ANDROID_KEY_PASSWORD -ErrorAction SilentlyContinue
    $password = $null
}

Protect-SigningDirectory $SigningDirectory
Write-Host "Signing directory: $SigningDirectory"
Write-Host "Keystore: $keyStorePath"
Write-Host "Recovery copy: $recoveryPath"
Write-Host "Certificate SHA-256: $fingerprint"
Write-Warning 'Back up the keystore and recovery copy now. Losing them prevents direct APK updates.'
