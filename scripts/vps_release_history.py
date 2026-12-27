#!/usr/bin/env python3
"""Takt VPS source history. Default and --capture are read-only, including via python3 -IB -.

--record TOKEN --commit COMMIT publishes one new receipt after the health check,
while current still names the old service. Never read .env or application data.
The inventory token identifies evidence, not a delete permit.
"""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

ROOT = Path("/opt/takt/releases")
CONTAINER = "takt-messenger"
HISTORY = ".takt-release-history.json"
COMMIT = ".takt-release-commit"
NAME = re.compile(r"[0-9a-f]{7}-release-[a-zA-Z0-9_-]{8}")
SHA = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
# Historical VPS kits: commit, API archive digest, digest of {relative path: byte count}.
# Their installed .env and .takt-api-N.json are outside the 284-file source manifest.
# 206 copied its predecessor in place, so its partial manifest is deliberately excluded.
KITS = {
    207: ("b988a18f54b30381f02b9382fd43244e28c01a28",
          "8982a4b8c1182869a2a66d8749f1cef5d7cc35bacefef4940a66d8f6eed04925",
          "8a9478f620af0f04cbb2692261796d2a99b444dc5336b1d6ee75a934143685c2"),
    208: ("cb40472ccbf5cc1aec6842f9d942718fad621acc",
          "9e0730358d913e2523a3da5696ffbdd9ed67676aef69ea01de5d5184f197114b",
          "05ff0562db1ef26709d2e8497a26ebb5f815362c5fb187ddeb52e2df35d50a4e"),
    209: ("3aa492c28e3960afb727b275f66914e53c187627",
          "d641f0ceec6772a03eeccd9f72826146334e652c8bcacd451946ca13ff70a7b0",
          "8997e537753c8f53729f065dc1853992bdf9cfeabe64c4e85be89f0fd2af3cd9"),
}


class Unconfirmed(ValueError):
    pass


def check(ok):
    if not ok:
        raise Unconfirmed("release_unconfirmed")


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode("ascii")).hexdigest()


def docker(*args):
    return subprocess.check_output(
        ["docker", "-H", "unix:///var/run/docker.sock", *args], timeout=15,
        env={"HOME": "/nonexistent", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"},
        stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True).splitlines()


def release_name(raw):
    name = Path(raw).name
    check(NAME.fullmatch(name) and raw == str(ROOT / name))
    return name


def linked_release():
    link = ROOT.parent / "current"
    target = Path(os.readlink(link))
    return release_name(str(target if target.is_absolute() else link.parent / target))


def services(inventory=False):
    ids = [CONTAINER]
    if inventory:
        ids = docker("ps", "-aq", "--no-trunc")
        check(0 < len(ids) <= 256 and all(SHA.fullmatch(i) for i in ids))
    # No environment, command line or health logs. Include stopped containers.
    fmt = ('[{{json .Name}},{{json .Image}},{{with .Config.Labels}}{{json (index . "com.docker.compose.project")}},'
           '{{json (index . "com.docker.compose.service")}},'
           '{{json (index . "com.docker.compose.project.working_dir")}},'
           '{{json (index . "com.docker.compose.project.config_files")}},{{else}}null,null,null,null,{{end}}'
           '{{if and (eq .State.Status "running") .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
           '[{{range .Mounts}}[{{json .Source}},{{json .Destination}},{{.RW}}],{{end}}null]]')
    rows = docker("inspect", "--type=container", "-f", fmt, *ids)
    check(len(rows) == len(ids))
    live, paths, images = [], set(), set()
    for row in rows:
        name, image, project, service, folder, config, health, mounts = json.loads(row)
        paths.update(Path(os.path.normpath(src)) for src, _, _ in mounts[:-1] if src and src.startswith("/"))
        if name != "/" + CONTAINER:
            images.add(image)
            refs = [folder, *(config or "").split(",")]
            paths.update(Path(os.path.normpath(p)) for p in refs if p and p.startswith("/"))
            continue
        check(service == "takt" and health == "healthy" and IMAGE.fullmatch(image)
              and re.fullmatch("[a-z0-9][a-z0-9_-]*", project))
        volume, = [src for src, dst, writable in mounts[:-1] if dst == "/data" and writable]
        check(Path(volume).is_absolute())
        live.append((release_name(folder), image, project, volume))
    actor, = live
    return actor, paths, images


def mountpoints():
    # Device numbers alone cannot identify same-device bind mounts.
    with open("/proc/self/mountinfo", "rb") as stream:
        return {Path(os.fsdecode(re.sub(rb"\\([0-7]{3})", lambda m: bytes([int(m[1], 8)]),
                                        line.split(b" ", 5)[4]))) for line in stream}


@contextmanager
def directory(name, parent=None):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NOATIME
    fd = os.open(name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        check(not info.st_mode & 0o022)
        if parent is not None:
            root = os.fstat(parent)
            check(info.st_dev == root.st_dev and info.st_uid == root.st_uid)
        yield fd
    finally:
        os.close(fd)


def metadata(fd, name):
    """Read only small, explicitly named deployment metadata, never .env."""
    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= 4096
          and info.st_uid == os.fstat(fd).st_uid and not info.st_mode & 0o022)
    src = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME, dir_fd=fd)
    try:
        check(os.path.samestat(info, os.fstat(src)))
        value = os.read(src, 4097)
        check(len(value) == info.st_size and os.fstat(src).st_ctime_ns == info.st_ctime_ns)
        return value.decode("ascii")
    finally:
        os.close(src)


def receipt(fd, name):
    def unique(pairs):
        values = dict(pairs)
        check(len(values) == len(pairs))
        return values
    return json.loads(metadata(fd, name), object_pairs_hook=unique)


def source(fd, version):
    """Check layout without reading payloads. Nonstandard trees are never older candidates."""
    sizes, directories, stamp = {}, set(), {}
    total = 0
    marker = f".takt-api-{version}.json"

    def walk(parent, prefix=""):
        nonlocal total
        before = os.fstat(parent)
        total += before.st_blocks * 512
        with os.scandir(parent) as entries:
            for entry in entries:
                key = prefix + entry.name
                check(len(stamp) < 1024 and key.count("/") < 12)
                info = entry.stat(follow_symlinks=False)
                check(info.st_dev == before.st_dev and info.st_uid == before.st_uid and not info.st_mode & 0o022)
                stamp[key] = (info.st_ino, info.st_ctime_ns, info.st_size, info.st_mtime_ns)
                if stat.S_ISDIR(info.st_mode):
                    directories.add(key)
                    with directory(entry.name, parent) as child:
                        check(os.path.samestat(info, os.fstat(child)))
                        walk(child, key + "/")
                    continue
                check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
                if key == ".env":
                    check(not info.st_mode & 0o077)
                    continue
                total += info.st_blocks * 512
                if key != marker:
                    sizes[key] = info.st_size
        check(before.st_ctime_ns == os.fstat(parent).st_ctime_ns)

    walk(fd)
    check(".env" in stamp and marker in stamp and digest(sizes) == KITS[version][2])
    check(all(stamp[k][-1] <= stamp[marker][-1] for k in sizes))
    check(directories == {str(p) for k in sizes for p in Path(k).parents if p != Path(".")})
    return total, digest(stamp)


def safe_release(name, mounts):
    check(NAME.fullmatch(name) and not any(m == ROOT / name or ROOT / name in m.parents for m in mounts))


def historical(root, actor, version, mounts, expected_env=None):
    name, image, project, volume = actor
    commit, api, _ = KITS[version]
    safe_release(name, mounts)
    check(name.startswith(commit[:7] + "-"))
    with directory(name, root) as fd:
        size, stamp = source(fd, version)
        ref = receipt(fd, f".takt-api-{version}.json")
    check(ref["commit"] == commit and ref["api_sha"] == api and ref["image"] == image
          and ref["project"] == project and ref["volume"] == volume and IMAGE.fullmatch(ref["old_image"])
          and SHA.fullmatch(ref["new_env"]) and ref["new_env"] == ref["old_env"])
    check(image != ref["old_image"] and (expected_env is None or ref["new_env"] == expected_env))
    previous = release_name(ref["previous"]), ref["old_image"], project, volume
    return previous, size, digest([actor, commit, previous, stamp]), ref["old_env"]


def standard(fd, actor, commit):
    check(re.fullmatch("[0-9a-f]{40}", commit) and actor[0].startswith(commit[:7] + "-")
          and metadata(fd, COMMIT) == commit + "\n")
    return digest([actor, commit])


def inspect_releases():
    """Read-only aggregate. An incomplete chain can never promote an older directory."""
    counts = dict(current=0, previous=0, proven_older=0, held=0, other=0)
    sizes = dict(previous=0, proven_older=0)
    issues, evidence = {}, []
    result = dict(counts=counts, allocated_mib=sizes, issues=issues, token=None)
    try:
        check(ROOT.resolve(strict=True) == ROOT)
        actor, paths, images = services(inventory=True)
        mounts = mountpoints()
        check(linked_release() == actor[0])
        with directory(ROOT) as root:
            names = sorted(os.listdir(root))
            check(actor[0] in names)
            counts["held"] = sum(bool(NAME.fullmatch(n)) for n in names) - 1
            counts["other"] = len(names) - counts["held"] - 1
            counts["current"] = 1
            evidence.extend([actor, names])
            safe_release(actor[0], mounts)
            if actor[0].startswith(KITS[209][0][:7] + "-"):
                actor, _, token, env = historical(root, actor, 209, mounts)
                evidence.append(token)
                version = 208
                prior = None
            else:
                with directory(actor[0], root) as fd:
                    transition = receipt(fd, HISTORY)
                    check(transition["to"] == standard(fd, actor, transition["commit"]))
                actor = (transition["previous"], transition["image"], *actor[2:])
                check(IMAGE.fullmatch(actor[1]) and actor[1] != evidence[0][1] and SHA.fullmatch(transition["from"]))
                version, prior, env = 209, transition["from"], None
            for v in range(version, 206, -1):
                if v != version:
                    path = ROOT / actor[0]
                    if actor[1] in images or any(p == path or p in path.parents or path in p.parents for p in paths):
                        evidence.append("held")
                        break
                previous, size, token, env = historical(root, actor, v, mounts, env)
                if v == version:
                    check(prior is None or prior == token)
                    role = "previous"
                else:
                    role = "proven_older"
                evidence.append([role, token])
                counts["held"] -= 1
                counts[role] += 1
                sizes[role] += size
                actor = previous
            check(linked_release() == evidence[0][0] and sorted(os.listdir(root)) == names)
        result["token"] = digest(evidence)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, RuntimeError):
        issues["unconfirmed"] = 1
        counts["held"] += counts["proven_older"]
        counts["proven_older"] = sizes["proven_older"] = 0
    result["allocated_mib"] = {k: round(v / 2**20, 2) for k, v in sizes.items()}
    return result


def capture_transition():
    """Called before compose up. Return a fingerprint of the healthy .209 predecessor."""
    actor, _, _ = services()
    check(ROOT.resolve(strict=True) == ROOT and actor[0] == linked_release())
    with directory(ROOT) as root:
        return historical(root, actor, 209, mountpoints())[2]


def record_transition(token, commit):
    """Only after the new health check, before switching current. Never overwrite a receipt."""
    actor, _, _ = services()
    check(ROOT.resolve(strict=True) == ROOT and SHA.fullmatch(token))
    old, mounts = linked_release(), mountpoints()
    check(actor[0] != old)
    safe_release(actor[0], mounts)
    safe_release(old, mounts)
    with directory(ROOT) as root, directory(old, root) as prior, directory(actor[0], root) as new:
        image = receipt(prior, ".takt-api-209.json")["image"]
        check(IMAGE.fullmatch(image) and actor[1] != image
              and historical(root, (old, image, *actor[2:]), 209, mounts)[2] == token)
        payload = {"previous": old, "image": image, "commit": commit, "from": token,
                   "to": standard(new, actor, commit)}
        # Linux unnamed inode + linkat: an interruption cannot expose a partial receipt.
        with os.fdopen(os.open(".", os.O_WRONLY | os.O_TMPFILE, 0o600, dir_fd=new), "wb") as stream:
            stream.write(json.dumps(payload, sort_keys=True).encode("ascii"))
            stream.flush()
            os.fsync(stream.fileno())
            check(linked_release() == old and services()[0] == actor
                  and os.path.samestat(os.fstat(new), os.stat(actor[0], dir_fd=root, follow_symlinks=False)))
            os.link(f"/proc/self/fd/{stream.fileno()}", HISTORY, dst_dir_fd=new, follow_symlinks=True)
        os.fsync(new)


def main(args):
    try:
        if not args:
            result = inspect_releases()
            print(json.dumps(result, separators=(",", ":")))
            return int(bool(result["issues"]))
        if args == ["--capture"]:
            print(capture_transition())
            return 0
        if len(args) == 4 and args[0] == "--record" and args[2] == "--commit":
            record_transition(args[1], args[3])
            print('{"recorded":1}')
            return 0
    except (Exception, KeyboardInterrupt):
        pass
    print('{"issues":{"unconfirmed":1}}')
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
