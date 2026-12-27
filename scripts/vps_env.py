#!/usr/bin/env python3
"""Check that a staged Compose release preserves the running Takt configuration."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

COMPOSE = "docker-compose.vps.yml"
CONTAINER = "takt-messenger"
PROBE = "_TAKT_COMPOSE_DOLLAR_CHECK"
KEY = r"(?:TAKT_[A-Z0-9_]+|GIPHY_API_KEY)"


def check(ok):
    if not ok:
        raise ValueError("configuration unavailable or inconsistent")


def live_config(entries):
    check(isinstance(entries, list))
    values = {}
    for line in entries:
        name, separator, value = line.partition("=")
        if re.fullmatch(KEY, name):
            check(separator and name not in values)
            values[name] = value
    check(values.get("TAKT_SECRET_KEY"))
    return values


def fallback(compose, active):
    # Compose double-quoted .env syntax. Escape backslashes before control sequences.
    keys = set(re.findall(r"\$\{(" + KEY + r")(?=[-:}])", compose))
    check("TAKT_SECRET_KEY" in keys)
    lines = []
    for name in sorted(keys):
        if name not in active:
            continue
        value = active[name]
        check(not any(ch in value for ch in "\r\n\0"))
        quoted = value.replace("\\", "\\\\").replace('"', '\\"').replace("$", "$$").replace("\t", "\\t")
        lines.append(f'{name}="{quoted}"\n')
    return "".join(lines).encode("utf-8")


def matches(active, resolved):
    candidate = resolved["services"]["takt"]["environment"]
    check(isinstance(candidate, dict) and candidate.get(PROBE) in ("$", "$$"))
    check(all(candidate.get(name) == value.replace("$", candidate[PROBE]) for name, value in active.items()))
    # A stale .env must not add privileges to a service without an administrator.
    if "TAKT_ADMIN_IDS" not in active:
        check(not candidate.get("TAKT_ADMIN_IDS"))


def read_regular(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        check(stat.S_ISREG(info.st_mode) and info.st_size <= 2**20)
        return stream.read()


def stage_config(current, release, active):
    source, staged = current / ".env", release / ".env"
    try:
        content = read_regular(source)
        strategy = "existing-file"
    except FileNotFoundError:
        content = fallback(read_regular(release / COMPOSE).decode(), active)
        strategy = "running-container"
    if os.path.lexists(staged):
        # A frontend overlay may already contain the copied current .env.
        check(strategy == "existing-file" and read_regular(staged) == content)
        check(staged.stat().st_nlink == 1 and not staged.samefile(source))
        os.chmod(staged, 0o600, follow_symlinks=False)
    else:
        fd = os.open(staged, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(fd)
    return strategy


def docker_json(*arguments, cwd=None, overlay=None):
    # Never relay command diagnostics or interpolated configuration to deployment logs.
    data = subprocess.run(["docker", *arguments], cwd=cwd, timeout=25, check=True, input=overlay or b"",
                          env={**os.environ, PROBE: "$"},
                          stderr=subprocess.DEVNULL, stdout=subprocess.PIPE).stdout
    return json.loads(data)


def compose_config(project, release):
    # Compose versions differ in whether "config" doubles literal dollar signs.
    # Probe only its JSON serialization, never the actual "up" service.
    overlay = {"services": {"takt": {"environment": {PROBE: "${" + PROBE + "}"}}}}
    return docker_json("compose", "-p", project, "-f", COMPOSE, "-f", "-", "config", "--format", "json",
                       cwd=release, overlay=json.dumps(overlay).encode("ascii"))


def main(mode, current, release, project):
    current, release = Path(current), Path(release)
    check(current == current.resolve(strict=True) and release == release.resolve(strict=True)
          and current.parent == release.parent and current != release)
    check(mode in ("stage", "check") and re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project))
    active = live_config(docker_json("inspect", "--format", "{{json .Config.Env}}", CONTAINER))
    strategy = stage_config(current, release, active) if mode == "stage" else "rechecked"
    resolved = compose_config(project, release)
    matches(active, resolved)
    print("TAKT_DEPLOY_CONFIG verified env=" + strategy)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception:
        sys.exit("Takt configuration check failed. Existing container preserved.")
