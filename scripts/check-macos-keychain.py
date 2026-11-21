#!/usr/bin/env python3
"""No production records or keychains: exercise real ACLs on synthetic data."""
import hashlib
import os
from pathlib import Path
import secrets
import shlex
import shutil
import subprocess
import uuid

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
os.umask(0o077)
fixture = ROOT / "macos-native/.build/vault-regression" / uuid.uuid4().hex
fixture.mkdir(parents=True, mode=0o700)
password = fixture / "password"
password.write_text(secrets.token_urlsafe(40))
keychain = fixture / "fixture.keychain-db"
previous = shlex.split(subprocess.check_output(["security", "list-keychains", "-d", "user"], text=True))


def run(args):
    result = subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=120)
    if result.returncode:
        # Test output contains no credentials. Restrict diagnostics to the tail.
        raise RuntimeError(result.stdout[-2000:] + result.stderr[-2000:])
    return result.stdout.strip()


try:
    binaries = []
    for name, flags in [("first", []), ("second", ["-Xswiftc", "-DKEYCHAIN_SECOND_BUILD"])]:
        run(["swift", "build", "--package-path", "macos-native", "--product", "TaktVaultChecks", *flags])
        folder = Path(run(["swift", "build", "--package-path", "macos-native", "--show-bin-path"]))
        target = fixture / name / "TaktVaultChecks"
        target.parent.mkdir()
        shutil.copy2(folder / "TaktVaultChecks", target)
        binaries.append(target)
    assert hashlib.sha256(binaries[0].read_bytes()).digest() != hashlib.sha256(binaries[1].read_bytes()).digest()
    print(run(["python3", "scripts/sign-macos-swift.py", *binaries]), flush=True)
    requirements = [subprocess.run(["codesign", "-d", "-r-", str(p)], capture_output=True, text=True).stdout.strip() for p in binaries]
    assert requirements[0] == requirements[1] and "certificate leaf" in requirements[0], requirements
    print("PASS: different builds retain identical certificate-bound requirements", flush=True)
    stranger = fixture / "stranger" / "TaktVaultChecks"
    stranger.parent.mkdir(); shutil.copy2(binaries[0], stranger)
    run(["codesign", "--force", "--sign", "-", stranger])
    for binary, mode in [(binaries[0], "create"), (stranger, "unrelated"), (binaries[1], "read")]:
        print(run([binary, mode, keychain, password]), flush=True)
    for binary, mode in [(stranger, "denied"), (binaries[1], "locked"), (binaries[0], "read")]:
        print(run([binary, mode, keychain, password]), flush=True)
finally:
    current = shlex.split(subprocess.check_output(["security", "list-keychains", "-d", "user"], text=True))
    if current != previous:
        subprocess.run(["security", "list-keychains", "-d", "user", "-s", *previous], check=True)
    subprocess.run(["security", "lock-keychain", str(keychain)], capture_output=True)
