param(
    [switch]$Apply,
    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\takt_vps_codex_ed25519')
)

$ErrorActionPreference = 'Stop'
$previousHash = '2a72e4a7ebc1b0e363f1d8d697e139c15bcbcc3f519821dcbbfec95cfad912ed'
$previousSignatureHash = '9bed6674ea8ccc4fa2c65dee97b9b4b60d373974e68eded13de286e45a55585e'
$mode = if ($Apply) { 'apply' } else { 'check' }
$remote = @'
set -euo pipefail
docker exec -u 0 takt-messenger sh -eu -c '
    cd /data/downloads
    previous=Takt-0.8.176-windows-x64-setup.exe
    candidate=Takt-0.8.178-windows-x64-setup.exe
    archive=.withdrawn-windows-0.8.178
    test -f "$previous" && test ! -L "$previous"
    test -f "$previous.sig" && test ! -L "$previous.sig"
    printf "%s  %s\n%s  %s\n" "$1" "$previous" "$2" "$previous.sig" | sha256sum -c -
    if [ "$3" = apply ]; then
        mkdir -p -- "$archive"
        test ! -L "$archive"
        # Removing the EXE first stops both Windows update endpoints.
        for file in "$candidate" "$candidate.sig"; do
            if [ -e "$file" ]; then
                test -f "$file" && test ! -L "$file"
                test ! -e "$archive/$file"
                mv -- "$file" "$archive/$file"
            fi
        done
        test ! -e "$candidate" && test ! -e "$candidate.sig"
        printf "%s\n" "Windows 0.8.178 withdrawn. Windows 0.8.176 remains available."
    else
        printf "%s\n" "Windows 0.8.176 rollback files verified. No packages moved."
    fi
' sh '__PREVIOUS_HASH__' '__PREVIOUS_SIGNATURE_HASH__' '__MODE__'
'@
$remote = $remote.Replace('__PREVIOUS_HASH__', $previousHash).Replace('__PREVIOUS_SIGNATURE_HASH__', $previousSignatureHash).Replace('__MODE__', $mode)
$payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remote.Replace("`r`n", "`n") + "`n"))
$ssh = 'C:\Program Files\Git\usr\bin\ssh.exe'
& $ssh -T -o BatchMode=yes -o ConnectTimeout=15 -o IdentitiesOnly=yes -i $KeyPath root@151.243.181.177 "printf '%s' '$payload' | base64 -d | bash"
if ($LASTEXITCODE -ne 0) { throw 'Windows rollback check failed.' }
