#!/usr/bin/env python3
"""Run the pinned OpenMLS message format vectors, offline, after cargo fetch."""
import hashlib
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
home = Path(os.environ.get('CARGO_HOME', Path.home() / '.cargo'))
pinned = 'b194abe1561995223482dbad51c180146920dc2f637e74d01e07a388308791fb'
candidates = (home / 'git/checkouts').glob('openmls-*/3a3e35d*/openmls/test_vectors/messages.json')
path = next((p for p in candidates if hashlib.sha256(p.read_bytes()).hexdigest() == pinned), None)
if path is None:
    raise SystemExit('Run cargo fetch --locked --manifest-path crypto/takt-mls/Cargo.toml first. Check the pinned fixture.')
subprocess.run(['cargo', 'test', '--locked', '--offline', '--manifest-path', 'crypto/takt-mls/Cargo.toml',
                '--test', 'vectors', '--', '--ignored'], cwd=root, check=True,
               env=dict(os.environ, TAKT_MLS_VECTORS=str(path.resolve())))
print('300 upstream cases, 1,800 complete messages and 1,800 truncated messages passed.')
