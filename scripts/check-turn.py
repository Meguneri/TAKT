#!/usr/bin/env python3
"""Exercise the production RTC controller using local disposable coturn. No VPS."""
import argparse
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[1]
server = shutil.which(os.environ.get("TAKT_TEST_TURNSERVER", "turnserver"))
if not server:
    sys.exit("Install coturn or set TAKT_TEST_TURNSERVER to its executable.")
folder = root / ".test-tmp"
folder.mkdir(exist_ok=True)
target = Path(tempfile.mkdtemp(prefix="turn-loopback-", dir=folder))
parser = argparse.ArgumentParser()
parser.add_argument("--transport",choices=["tcp", "udp", "both"],default="both")
parser.add_argument("--engine",choices=["chromium", "aiortc"],default="chromium")
options = parser.parse_args()
for transport in (("tcp", "udp") if options.transport=="both" else (options.transport,)):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1",0))
        port = probe.getsockname()[1]
    secret = secrets.token_hex(32)
    # Loopback peer connections are needed only for this isolated test. Limit
    # BOTH the listeners and relayed destinations to the one IPv4 loopback host.
    config = f"""listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port={port}
min-port=52200
max-port=52264
relay-threads=1
realm=takt.test.invalid
fingerprint
no-cli
no-tls
no-dtls
no-tcp-relay
no-multicast-peers
no-dynamic-ip-list
denied-peer-ip=0.0.0.0-255.255.255.255
allowed-peer-ip=127.0.0.1
allow-loopback-peers
use-auth-secret
static-auth-secret={secret}
total-quota=12
user-quota=6
pidfile={target}/turn-{transport}.pid
userdb={target}/fixture.sqlite
log-file=stdout
"""
    with tempfile.TemporaryFile(mode="w+b", dir=target) as source, (target / f"{transport}.log").open("wb") as log:
        source.write(config.encode())
        source.seek(0)
        fd = str(source.fileno())
        file = "/proc/self/fd/" + fd if sys.platform.startswith('linux') else "/dev/fd/" + fd
        child = subprocess.Popen([server, "-c", file], cwd=target, stdout=log, stderr=log,
                                 pass_fds=(source.fileno(),), stdin=subprocess.DEVNULL)
        try:
            for _ in range(70):
                if child.poll() is not None:
                    sys.exit(f"Local fixture failed to start, see {target}")
                try:
                    with socket.create_connection(("127.0.0.1",port), .25):
                        break
                except OSError:
                    time.sleep(.1)
            else:
                sys.exit(f"Local fixture did not bind, see {target}")
            env = dict(os.environ,TAKT_FIXTURE_TURN=f"turn:127.0.0.1:{port}?transport={transport}")
            args = (["node","scripts/audit-calls.mjs","--relay"] if options.engine=="chromium"
                    else [os.environ.get("TAKT_AIORTC_PYTHON",sys.executable),"scripts/audit-turn-peer.py"])
            subprocess.run(args,cwd=root,env=env,input=secret.encode(),check=True,timeout=105)
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()

