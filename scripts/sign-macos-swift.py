#!/usr/bin/env python3
"""Stable local signing identity, isolated from the user's login keychain.

The encrypted private key and dedicated keychain stay in the ignored .build
directory. Never add this certificate to system trust or grant all-app access.
"""
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
IDENTITY = ROOT / "macos-native/.build/local-signing"


def run(args):
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode:
        # Some invocations contain a temporary keychain passphrase. Do not
        # print command arguments, subprocess exceptions or unfiltered output.
        raise RuntimeError(f"Local signing operation failed: {Path(args[0]).name} {args[1]} ({result.returncode})")
    return result.stdout.strip()


def prepare():
    os.umask(0o077)
    IDENTITY.mkdir(parents=True, exist_ok=True, mode=0o700)
    password_file = IDENTITY / "password"
    if not password_file.exists():
        if any(IDENTITY.iterdir()):
            raise RuntimeError("Signing password missing; preserving existing signing material.")
        password_file.write_text(secrets.token_urlsafe(48))
    password = password_file.read_text().strip()
    key = IDENTITY / "private-key.pem"
    cert = IDENTITY / "certificate.pem"
    p12 = IDENTITY / "identity-compatible.p12"
    keychain = IDENTITY / "takt-signing.keychain-db"
    config = IDENTITY / "certificate.conf"
    if not cert.exists():
        if key.exists() or keychain.exists():
            raise RuntimeError("Signing certificate missing; refusing to replace the existing identity.")
        config.write_text("""[req]
distinguished_name = name
x509_extensions = signing
prompt = no
[name]
CN = TAKT Local Development
[signing]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
""")
        run(["openssl", "req", "-new", "-newkey", "rsa:2048", "-x509", "-sha256", "-days", "3650", "-config", str(config), "-keyout", str(key), "-out", str(cert), "-passout", f"file:{password_file}"])
    if not p12.exists() or p12.stat().st_size == 0:
        # OpenSSL consumes two lines if passin and passout name the same file.
        export_password = IDENTITY / "export-password"
        export_password.write_text(password + "\n")
        run(["openssl", "pkcs12", "-export", "-inkey", str(key), "-in", str(cert), "-out", str(p12), "-name", "TAKT Local Development", "-keypbe", "PBE-SHA1-3DES", "-certpbe", "PBE-SHA1-3DES", "-macalg", "sha1", "-passin", f"file:{password_file}", "-passout", f"file:{export_password}"])
    if not keychain.exists():
        previous = shlex.split(run(["security", "list-keychains", "-d", "user"]))
        try:
            run(["security", "create-keychain", "-p", password, str(keychain)])
        finally:
            # Creating a keychain may add it to the user's search list. Keep
            # that list unchanged; codesign receives the explicit path below.
            current = shlex.split(run(["security", "list-keychains", "-d", "user"]))
            if current != previous:
                run(["security", "list-keychains", "-d", "user", "-s", *previous])
    run(["security", "unlock-keychain", "-p", password, str(keychain)])
    fingerprint = run(["openssl", "x509", "-in", str(cert), "-noout", "-fingerprint", "-sha1"]).split("=")[-1].replace(":", "")
    identities = run(["security", "find-identity", "-p", "codesigning", str(keychain)])
    if fingerprint.upper() not in identities.upper():
        run(["security", "import", str(p12), "-k", str(keychain), "-P", password, "-T", "/usr/bin/codesign", "-x"])
        run(["security", "set-key-partition-list", "-S", "apple-tool:,codesign:", "-s", "-k", password, str(keychain)])
    return keychain, fingerprint


def main():
    if len(sys.argv) < 2:
        raise RuntimeError("Provide an app or test executable to sign.")
    keychain, fingerprint = prepare()
    try:
        for target in sys.argv[1:]:
            run(["codesign", "--force", "--sign", fingerprint, "--keychain", str(keychain), "--timestamp=none", target])
            run(["codesign", "--verify", "--deep", "--strict", target])
        print("PASS: stable local signature verified")
    finally:
        run(["security", "lock-keychain", str(keychain)])


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
