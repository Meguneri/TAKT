"""Synthetic standalone release history. No live Docker, VPS, archive or user access."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest

from scripts import vps_release_history as history

pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux host release history")
PRIVATE = "private-fixture-value"
PROJECT = "synthetic-project"
VOLUME = "/synthetic/not-a-real-volume"


def image(version):
    return "sha256:" + sha256(str(version).encode()).hexdigest()


def marker(state, version):
    return state.folders[version] / f".takt-api-{version}.json"


def edit(path, **values):
    row = json.loads(path.read_bytes())
    row.update(values)
    path.write_text(json.dumps(row), encoding="ascii")


def point(state, version):
    nxt = state.root.parent / "next"
    nxt.symlink_to(state.folders[version])
    os.replace(nxt, state.link)


@pytest.fixture
def state(tmp_path, monkeypatch):
    root = tmp_path / "releases"
    root.mkdir(mode=0o755)
    monkeypatch.setattr(history, "ROOT", root)
    monkeypatch.setattr(history, "mountpoints", lambda: set())
    commits = {v: kit[0] for v, kit in history.KITS.items()}
    commits.update({206:"49407c6" + "0"*33, 210:"deface0" + "0"*33})
    paths = {v: root / (commit[:7] + "-release-abcdefgh") for v, commit in commits.items()}
    state = SimpleNamespace(root=root, link=tmp_path/"current", folders=paths, commits=commits,
                            version=209, health="healthy", other=[], calls=[])
    (root/"unrelated").mkdir()
    (root/(commits[208][:7]+"-release-ffffffff")).mkdir()  # Unswitched retry; never select by age.
    for v in (206,207,208,209):
        target = paths[v]
        target.mkdir(mode=0o700)
        if v == 206:
            continue
        (target/".env").write_text(PRIVATE)
        (target/".env").chmod(0o600)
        payload = {"app.py":b"fake", "static/data.txt":b"x" * 32768, "docker-compose.vps.yml":b"fixture"}
        for path, data in payload.items():
            p = target/path
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        commit, api, _ = history.KITS[v]
        sizes = {name:len(raw) for name, raw in payload.items()}
        monkeypatch.setitem(history.KITS, v, (commit, api, history.digest(sizes)))
        ref = dict(previous=str(paths[v-1]), old_image=image(v-1), image=image(v), commit=commit, api_sha=api,
                   project=PROJECT, volume=VOLUME, old_env="a"*64, new_env="a"*64)
        marker(state,v).write_text(json.dumps(ref),encoding="ascii")
        marker(state,v).chmod(0o600)
    point(state,209)

    def command(args, **kwargs):
        state.calls.append((args,kwargs))
        assert args[:3] == ["docker","-H","unix:///var/run/docker.sock"]
        assert kwargs["stdin"] == kwargs["stderr"] == subprocess.DEVNULL
        if args[3] == "ps":
            assert args[4:] == ["-aq","--no-trunc"]
            return "".join(f"{i:064x}\n" for i in range(1+len(state.other)))
        assert args[3:6] == ["inspect","--type=container","-f"]
        assert ".Config.Env" not in args[6] and ".Mounts" in args[6]
        assert '.State.Status "running"' in args[6]
        rows = [["/"+history.CONTAINER,image(state.version),PROJECT,"takt",str(paths[state.version]),"",
                 state.health,[[VOLUME,"/data",True],None]]]
        if args[-1] != history.CONTAINER:
            rows += state.other
        return "".join(json.dumps(row)+"\n" for row in rows)

    monkeypatch.setattr(history.subprocess,"check_output",command)
    return state


def stage(state):
    token = history.capture_transition()
    state.version = 210
    state.folders[210].mkdir(mode=0o700)
    (state.folders[210]/history.COMMIT).write_text(state.commits[210]+"\n",encoding="ascii")
    return token


def test_chain_does_not_use_mtime_or_read_sources_env_or_unknown_directories(state, monkeypatch):
    before = sorted((str(p), p.lstat().st_ctime_ns) for p in state.root.rglob("*"))
    real = os.open
    opened = []

    def observe(name, flags, *args, **kwargs):
        opened.append(str(name))
        if not flags & os.O_DIRECTORY:
            assert str(name).startswith(".takt-api-")
        return real(name,flags,*args,**kwargs)

    monkeypatch.setattr(os, "open", observe)
    result = history.inspect_releases()
    assert result["counts"] == dict(current=1, previous=1, proven_older=1, held=2, other=1)
    assert result["allocated_mib"]["proven_older"] > 0
    assert not result["issues"] and history.SHA.fullmatch(result["token"])
    assert history.inspect_releases() == result
    assert state.folders[206].name not in opened and "unrelated" not in opened
    assert before == sorted((str(p), p.lstat().st_ctime_ns) for p in state.root.rglob("*"))
    for value in (str(state.root), PRIVATE, PROJECT, VOLUME, image(209), "abcdefgh"):
        assert value not in json.dumps(result)


@pytest.mark.parametrize("change", ["wrong_image","wrong_volume","wrong_project","mismatch_env","old_commit",
                                    "wrong_api","traversal","broken_previous","bad_symlink","hardlink","unknown_key",
                                    "unexpected_dir","missing_file","modified","mount","bad_health","split_live"])
def test_uncertain_history_never_proves_older(state, monkeypatch, change):
    old = state.folders[207]
    if change == "wrong_image":
        edit(marker(state,209),old_image=image(207))
    elif change == "wrong_volume":
        edit(marker(state,208),volume="/foreign")
    elif change == "wrong_project":
        edit(marker(state,208),project="foreign")
    elif change == "mismatch_env":
        edit(marker(state,208),new_env="c"*64,old_env="c"*64)
    elif change == "old_commit":
        edit(marker(state,207),commit=state.commits[208])
    elif change == "wrong_api":
        edit(marker(state,209),api_sha="f"*64)
    elif change == "traversal":
        edit(marker(state,209),previous=str(state.root/".."/"releases"/state.folders[208].name))
    elif change == "broken_previous":
        edit(marker(state,208),previous=str(state.root/(state.commits[207][:7]+"-release-12345678")))
    elif change == "bad_symlink":
        (old/"static").rename(state.root.parent/"outside")
        (old/"static").symlink_to(state.root.parent/"outside")
    elif change == "hardlink":
        os.link(old/"app.py",state.root.parent/"outside")
    elif change == "unknown_key":
        (old/"extra.pem").write_bytes(b"fixture")
    elif change == "unexpected_dir":
        (old/".ssh").mkdir()
    elif change == "missing_file":
        (old/"static/data.txt").rename(old/"static/other.txt")
    elif change == "modified":
        p = old/"app.py"
        info = marker(state,207).stat()
        os.utime(p,ns=(info.st_atime_ns,info.st_mtime_ns+2_000_000_000))
    elif change == "mount":
        monkeypatch.setattr(history,"mountpoints",lambda:{old/"static"})
    elif change == "bad_health":
        state.health = "starting"
    elif change == "split_live":
        point(state,208)
    result = history.inspect_releases()
    assert result["issues"] and result["token"] is None
    assert result["counts"]["proven_older"] == result["allocated_mib"]["proven_older"] == 0


@pytest.mark.parametrize("kind", ["image","working_dir","compose_file","mount","parent"])
def test_stopped_foreign_container_holds_directory(state, kind):
    old = state.folders[207]
    row = ["/unrelated", image(1), "foreign", None, None, None, None, [None]]
    if kind == "image":
        row[1] = image(207)
    if kind == "working_dir":
        row[4] = str(old)
    if kind == "compose_file":
        row[5] = str(old/"docker-compose.vps.yml")
    if kind in ("mount","parent"):
        row[-1] = [[str(old/"static" if kind == "mount" else state.root),"/app",False],None]
    state.other.append(row)
    report = history.inspect_releases()
    assert not report["issues"] and report["counts"]["held"] == 3
    assert report["counts"]["previous"] == 1 and not report["counts"]["proven_older"]


def test_record_complete_atomic_and_nonoverwriting(state):
    token = stage(state)
    dest = state.folders[210]/history.HISTORY
    history.record_transition(token,state.commits[210])
    before = dest.read_bytes()
    assert dest.stat().st_mode & 0o777 == 0o600
    assert PRIVATE.encode() not in before and VOLUME.encode() not in before and PROJECT.encode() not in before
    with pytest.raises(FileExistsError):
        history.record_transition(token,state.commits[210])
    assert dest.read_bytes() == before
    point(state,210)
    result = history.inspect_releases()
    assert not result["issues"]
    assert result["counts"]["previous"] == 1 and result["counts"]["proven_older"] == 2
    assert result["allocated_mib"]["proven_older"] > result["allocated_mib"]["previous"]
    edit(marker(state,209),image=image(208))
    assert history.inspect_releases()["counts"]["proven_older"] == 0


@pytest.mark.parametrize("change", ["token","commit","health","old","previous","mount","changed_service","interrupted"])
def test_no_partial_transition_on_failure(state,monkeypatch,change):
    token = stage(state)
    commit = state.commits[210]
    dest = state.folders[210]/history.HISTORY
    if change == "token":
        token = "a"*64
    elif change == "commit":
        commit = "d"*40
    elif change == "health":
        state.health = "unhealthy"
    elif change == "old":
        edit(marker(state,209),image=image(207))
    elif change == "previous":
        point(state,210)
    elif change == "mount":
        monkeypatch.setattr(history,"mountpoints",lambda:{state.folders[210]/"static"})
    elif change == "changed_service":
        original=history.services
        def changed():
            result=original()
            state.health="unhealthy"
            return result
        monkeypatch.setattr(history,"services",changed)
    elif change == "interrupted":
        def interrupted(*_):
            raise OSError(PRIVATE)
        monkeypatch.setattr(os,"fsync",interrupted)
    with pytest.raises((ValueError,OSError)):
        history.record_transition(token,commit)
    assert not dest.exists()
    assert sorted(p.name for p in dest.parent.iterdir()) == [history.COMMIT]


def test_no_inference_from_new_commit_alone(state):
    stage(state)
    point(state,210)
    result = history.inspect_releases()
    assert result["issues"] and result["counts"]["current"] == 1
    assert result["counts"]["previous"] == result["counts"]["proven_older"] == 0


@pytest.mark.parametrize("change", ["missing_token", "duplicate_key", "wrong_commit", "wrong_predecessor"])
def test_ambiguous_transition_preserves_old_sources(state, change):
    token = stage(state)
    history.record_transition(token, state.commits[210])
    point(state, 210)
    path = state.folders[210] / history.HISTORY
    if change == "missing_token":
        edit(path, **{"from": None})
    elif change == "duplicate_key":
        path.write_bytes(b'{"commit":"untrusted",' + path.read_bytes()[1:])
    elif change == "wrong_commit":
        edit(path, commit="a"*40)
    else:
        edit(path, previous=state.folders[208].name)
    result = history.inspect_releases()
    assert result["issues"] and not result["token"]
    assert result["counts"]["previous"] == result["counts"]["proven_older"] == 0


def test_cli_is_ascii_and_fails_without_sensitive_diagnostics(state,monkeypatch,capsys):
    source=Path(history.__file__).read_bytes()
    assert source.isascii()
    compile(source.replace(b"\n",b"\r\n"),"<stdin>","exec")
    assert history.main(["--capture"]) == 0
    assert history.SHA.fullmatch(capsys.readouterr().out.strip())
    assert history.main([]) == 0
    assert json.loads(capsys.readouterr().out)["counts"]["previous"] == 1
    def failed(*args,**kwargs):
        raise subprocess.CalledProcessError(1,PRIVATE,stderr=PRIVATE)
    monkeypatch.setattr(subprocess,"check_output",failed)
    for args in ([],["--capture"],["--apply",PRIVATE],["--record",PRIVATE,"--commit",PRIVATE]):
        assert history.main(args)==1
        out,err=capsys.readouterr()
        assert not err and PRIVATE not in out
        assert json.loads(out)["issues"] == {"unconfirmed":1}
