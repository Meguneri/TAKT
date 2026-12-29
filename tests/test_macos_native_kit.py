import importlib.util
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import subprocess
import zipfile

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("native_mac", ROOT / "scripts/package-macos-native.py")
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


CLT_SWIFT = "/Library/Developer/CommandLineTools/usr/bin/swift"


@pytest.mark.parametrize("swift,probe,full,review", [
    ("/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swift", None, True, False),
    (CLT_SWIFT, "available", True, False),
    (CLT_SWIFT, "available", True, True),
    (CLT_SWIFT, "missing", False, False),
    (CLT_SWIFT, "missing", False, True),
])
def test_xctest_and_offline_build_paths(monkeypatch, tmp_path, swift, probe, full, review):
    ran = []
    env = {"HOME": str(tmp_path)}
    flags = ["--package-path", tmp_path / "macOS", "--scratch-path", tmp_path / "swiftpm", "-j", "3"]

    def output(*cmd, **kwargs):
        assert kwargs["env"] == env
        if "-e" in cmd:
            assert probe and "canImport(XCTest)" in cmd[-1]
            return probe
        assert cmd == (swift, "build", *flags, "--show-bin-path")
        return str(tmp_path)

    def run(*cmd, **kwargs):
        assert kwargs["env"] == env
        ran.append(cmd)

    monkeypatch.setattr(native, "run", run)
    monkeypatch.setattr(native, "output", output)
    args = native.options(["--private-review"] if review else ["--build-only"])
    native.check_native_core(swift, flags, args, env)
    expected = [(swift, "test", *flags)] if full else []
    if review or not full:
        expected.append((swift, "build", *flags, "--product", "TaktContract"))
    if not full:
        expected.append((tmp_path / "TaktContract", "--offline"))
    if review:
        expected.append((tmp_path / "TaktContract", "--private"))
    assert ran == expected


def test_missing_xctest_only_allows_local_checks_and_real_failures_propagate(monkeypatch):
    monkeypatch.setattr(native, "output", lambda *_args, **_kwargs: "missing")
    with pytest.raises(SystemExit, match="Developer ID"):
        native.check_native_core(CLT_SWIFT, [], native.options(["--identity", "test"]), {})
    monkeypatch.setattr(native, "output", lambda *_args, **_kwargs: "unknown")
    with pytest.raises(SystemExit, match="XCTest"):
        native.check_native_core(CLT_SWIFT, [], native.options([]), {})

    def fail(*cmd, **kw):
        raise native.subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(native, "output", lambda *_args, **_kwargs: "available")
    monkeypatch.setattr(native, "run", fail)
    with pytest.raises(native.subprocess.CalledProcessError) as failure:
        native.check_native_core(CLT_SWIFT, [], native.options([]), {})
    assert failure.value.cmd == (CLT_SWIFT, "test")


def test_selected_sources_and_tracked_resources():
    paths = [path for path in native.output('git','-C',ROOT,'ls-files','-z').split('\0') if native.include(path)]
    native.validate(paths)
    for missing in ['.env','macOS/Package.resolved','macOS/.build/lib.swift','static/data/user.json',
                    'macOS/Sources/TaktMac/keys.p12','src-tauri/tauri.conf.json','src-tauri/gen/android/google-services.json',
                    'macOS/Resources/account.sqlite3','macOS/Sources/TaktMac/../../../tmp/test.swift']:
        assert not native.include(missing)
    assert native.resource('static/packs/hots/catalog.json') == 'catalog-hots.json'
    assert native.resource('macOS/Sources/TaktMac/MediaStore.swift') is None
    assert native.resource('macOS/Resources/ru.lproj/InfoPlist.strings') == 'ru.lproj/InfoPlist.strings'


def test_native_desktop_reactions_match_the_client_picker():
    source = (ROOT/'macOS/Sources/TaktMac/MessageRow.swift').read_text()
    client = (ROOT/'templates/messenger.html').read_text()
    menu = (ROOT/'static/js/conversation-menus.js').read_text()
    ordered = re.findall(r'data-message-reaction="([^"]+)" data-reaction-name=":([a-z0-9_]+):"', client)
    quick = re.search(r"for \(const emoji of (\[[^]]+\])\)",menu)
    assert quick and len(ordered) == 15
    actions = source.partition('private struct BubbleActions:View')[2]
    picker = actions.partition('static let reactions = [')[2].partition(']')[0]
    assert re.findall(r'\("([^"]+)","([^"]+)"\)',picker) == ordered
    assert json.loads(actions.partition("static let quick = ")[2].splitlines()[0]) == json.loads(quick[1].replace("'",'"'))


def test_native_theme_assets_are_whitelisted_and_required_in_the_installed_bundle():
    expected = {
        'macOS/Resources/Onest.ttf': 'Onest.ttf',
        'static/fonts/onest/OFL.txt': 'OFL.txt',
        'static/data/gaia-nearby-stars.csv': 'gaia-nearby-stars.csv',
        **{'static/images/'+name:name for name in (
            'cosmos-real-sky-fast.jpg','cosmos-real-sky.jpg','cosmos-real-sky-6000.webp',
            'wallpaper-akali.png','wallpaper-ahri.png','wallpaper-evelynn.png','wallpaper-kaisa.png'
        )},
        **{'macOS/Resources/'+name:name for name in (
            'aurora-desktop.webp','aurora-sky.webp','aurora-forest.webp',
            'aurora-atlas.png','aurora-stars.bin','Aurora.metal','takt-symbols.png','takt-symbols.json'
        )}
    }
    assert not native.include('macOS/Resources/other.ttf')
    assert not native.include('macOS/Resources/export.bin')
    assert not native.include('static/images/wallpaper-personal.png')
    assert not native.include('static/data/other.csv')
    paths = {path for path in native.output('git','-C',ROOT,'ls-files','-z').split('\0') if native.include(path)}
    for source,name in expected.items():
        assert native.include(source) and native.resource(source) == name
        assert source in paths and (ROOT/source).is_file()
        with pytest.raises(SystemExit):
            native.validate(paths-{source})
    assert native.sha((ROOT/'macOS/Resources/Onest.ttf').read_bytes()) == '966c5c29b4755da84b6854d5c21dd4eaa2420225d0e9874de602de176d4a9f31'
    assert 'SIL OPEN FONT LICENSE' in (ROOT/'static/fonts/onest/OFL.txt').read_text()
    assert (ROOT/'macOS/Resources/aurora-stars.bin').stat().st_size % 32 == 0
    icons = json.loads((ROOT/'macOS/Resources/takt-symbols.json').read_bytes())
    assert icons == re.findall(r'<symbol id="icon-([a-z0-9-]+)"', (ROOT/'templates/messenger.html').read_text(encoding='utf8'))
    png = (ROOT/'macOS/Resources/takt-symbols.png').read_bytes()
    assert int.from_bytes(png[16:20], 'big') == 8 * 128
    assert int.from_bytes(png[20:24], 'big') == ((len(icons) + 7) // 8) * 128
    for path in ('aurora-desktop.webp','aurora-sky.webp','aurora-forest.webp'):
        assert (ROOT/'macOS/Resources'/path).read_bytes()[8:12] == b'WEBP'


def test_private_storage_and_updates_have_distinct_scopes():
    meta = {"version":"0.8.210","revision":1098,"commit":"f"*40}
    normal = native.info(meta,native.options([]))
    review = native.info(meta,native.options(["--private-review"]))
    assert review["CFBundleIdentifier"] != normal["CFBundleIdentifier"]
    assert 'CFBundleURLTypes' not in review
    for props in (normal,review):
        assert 'SUFeedURL' not in props and 'NSAppTransportSecurity' not in props
        assert 'TAURI' not in str(props) and 'NSCameraUsageDescription' in props
        assert plistlib.loads(plistlib.dumps(props)) == props
    feed,key = 'https://example.com/macos/appcast.xml','B'*42+'A='
    assert native.updater(feed,key,'Developer ID',False)['SUFeedURL'] == feed
    for url in ['http://example.net/d.xml','https://username:pw@example.com/d.xml',
                'https://example.com/sparkle.xml?token=1','https://example.net:9000/d.xml']:
        with pytest.raises(SystemExit):
            native.updater(url,key,'Developer ID',False)
    for args in [(feed,key,'-',False),(feed,'?','Developer ID',False),(feed,key,'Developer ID',True)]:
        with pytest.raises(SystemExit):
            native.updater(*args)


def test_manifest_tampering_and_extra_entries_stop_before_extraction():
    names = [path for path in native.output('git','-C',ROOT,'ls-files','-z').split('\0') if native.include(path)]
    manifest = {"version":"1.0.0","revision":1,"commit":"a"*40,"files":{n:native.sha(b"ok") for n in names}}
    def inspect(extra=False,tamper=False):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf,"w") as out:
            out.writestr("manifest.json",json.dumps(manifest))
            out.writestr("__main__.py",b"")
            for path in names:
                out.writestr("source/"+path,b"changed" if tamper and path==names[0] else b"ok")
            if extra:
                out.writestr("source/../../outside",b"x")
        with zipfile.ZipFile(buf) as kit:
            return native.inspect(kit)
    assert inspect() == manifest
    with pytest.raises(SystemExit):
        inspect(extra=True)
    with pytest.raises(SystemExit):
        inspect(tamper=True)


@pytest.mark.parametrize("fail", [True,False])
def test_swap_preserves_previous_version_even_if_verification_fails(tmp_path,monkeypatch,fail,capsys):
    # Exercise absolute launch hints even if pytest runs under ~/Library/Caches.
    # The separate launch test checks shell expansion of paths inside HOME.
    monkeypatch.setenv("HOME",str(tmp_path / "home"))
    current = tmp_path / "App.app"
    build = tmp_path / "new"
    build.mkdir()
    candidate = build / "App.app"
    for folder,version in [(current,"old"),(candidate,"fresh")]:
        folder.mkdir()
        (folder / "version").write_text(version)
    def check(bundle,identifier):
        if fail and bundle==current and (bundle/"version").read_text()=="fresh":
            raise SystemExit("simulated signature failure")
        version = (bundle/"version").read_text()
        return native.Verified({"CFBundleVersion":"1" if version=="old" else "2",
                                "CFBundleShortVersionString":"0.8.210"},"",version)
    monkeypatch.setattr(native,"verify",check)
    monkeypatch.setattr(native,"is_running",lambda:False)
    if fail:
        with pytest.raises(SystemExit):
            native.swap(candidate,current,tmp_path,"id")
        assert (current/"version").read_text()=="old"
        assert (candidate/"version").read_text()=="fresh"
        assert not any(line.startswith("open ") for line in capsys.readouterr().out.splitlines())
    else:
        native.swap(candidate,current,tmp_path,"id")
        assert (current/"version").read_text()=="fresh"
        old = next(tmp_path.glob("previous-*/App.app"))
        assert (old/"version").read_text()=="old"
        with pytest.raises(SystemExit,match="новее"):
            native.swap(old,current,tmp_path,"id")
        assert (current/"version").read_text()=="fresh"
        native.swap(old,current,tmp_path,"id",rollback=True)
        assert (current/"version").read_text()=="old"
        commands = [shlex.split(line) for line in capsys.readouterr().out.splitlines() if line.startswith("open ")]
        assert commands == [["open",str(current)]] * 2


@pytest.mark.parametrize("review",[False,True])
def test_native_launch_command_points_only_to_the_verified_bundle(tmp_path,review,capsys,monkeypatch):
    home = tmp_path / "Тестовый Mac's $HOME"
    monkeypatch.setenv("HOME",str(home))
    name = native.application_name(native.options(["--private-review"] if review else []))
    apps = home / "Applications"
    for app in (apps / name, apps / ".takt-native" / "candidate-1" / name):
        native.launch_hint(app)
        command = capsys.readouterr().out.splitlines()[-1]
        assert command.startswith("open ") and str(home) not in command
        # Stub the macOS open utility. The shell must pass exactly one path.
        result = subprocess.check_output(["/bin/sh","-c",
            'open() { test "$#" = 1 && printf %s "$1"; }\n' + command],text=True)
        assert result == str(app)


def test_signer_uses_apple_chain_and_team_instead_of_display_name(monkeypatch,tmp_path):
    identifier = native.BUNDLE_ID
    prefix = f"Identifier={identifier}\nCDHash={'d'*40}\n"
    commands = []
    monkeypatch.setattr(native,"run",lambda *argv:commands.append(argv))
    def sign(lines):
        monkeypatch.setattr(native,"output",lambda *a,**kw:prefix+lines)
        return native.signing_info(tmp_path,identifier)
    assert sign("Signature=adhoc\nTeamIdentifier=not set") == ("","d"*40)
    assert not commands
    assert sign("Authority=Developer ID Application: Test\nTeamIdentifier=ABCDEFGHI2") == ("ABCDEFGHI2","d"*40)
    command = commands.pop()
    requirement = command[command.index("-R")+1]
    assert "anchor apple generic" in requirement and "1.2.840.113635.100.6.1.13" in requirement
    assert 'subject.OU] = "ABCDEFGHI2"' in requirement and f'identifier "{identifier}"' in requirement
    for invalid in ("Signature=adhoc\nTeamIdentifier=ABCDEFGHI2","Authority=Developer ID Application",
                    'TeamIdentifier=ABCDEFGHI2"\n','TeamIdentifier=ABCDEFGHI2\nTeamIdentifier=ABCDEFGHI2',
                    "Identifier=other\nSignature=adhoc"):
        with pytest.raises(SystemExit):
            sign(invalid)
    assert not commands


@pytest.mark.parametrize("rollback",[True,False])
@pytest.mark.parametrize("team,key",[("","old"),("OTHERTEAM2","old"),("APPLETEAM1","new"),("APPLETEAM1","")])
def test_signer_or_update_key_cannot_be_replaced_even_by_rollback(tmp_path,monkeypatch,rollback,team,key):
    current = tmp_path / "App.app"
    candidate = tmp_path / "candidate.app"
    current.mkdir()
    candidate.mkdir()
    meta = {"CFBundleVersion":"10","CFBundleShortVersionString":"0.8.210","SUPublicEDKey":"old"}
    other = {**meta,"SUPublicEDKey":key}
    if not key:
        other.pop("SUPublicEDKey")
    def verified(bundle,identifier):
        if bundle==current:
            return native.Verified(meta,"APPLETEAM1","current")
        return native.Verified(other,team,"candidate")
    monkeypatch.setattr(native,"verify",verified)
    monkeypatch.setattr(native,"is_running",lambda:False)
    with pytest.raises(SystemExit):
        native.swap(candidate,current,tmp_path,"id",rollback=rollback)
    assert current.is_dir() and candidate.is_dir() and not list(tmp_path.glob("previous-*"))


def test_update_requires_non_decreasing_versions_and_preserves_key():
    old = {"CFBundleVersion":"42","CFBundleShortVersionString":"0.8.210","SUPublicEDKey":"key"}
    signed = native.Verified(old,"APPLETEAM1","current")
    native.compatible(signed,{**old,"CFBundleVersion":"43"},signed.team)
    older = {**old,"CFBundleVersion":"44","CFBundleShortVersionString":"0.8.209"}
    with pytest.raises(SystemExit):
        native.compatible(signed,older,signed.team)
    native.compatible(signed,older,signed.team,rollback=True)


def test_private_build_folder_refuses_link_and_shared_writes(tmp_path):
    cache = tmp_path / "cache"
    native.private_folder(cache)
    link = tmp_path / "link"
    link.symlink_to(cache)
    with pytest.raises(SystemExit):
        native.private_folder(link)
    cache.chmod(0o770)
    with pytest.raises(SystemExit):
        native.private_folder(cache)


def test_clt_views_use_the_swiftui_property_wrapper_without_the_state_macro():
    folder = ROOT / "macOS/Sources/TaktMac"
    assert "typealias LocalState<Value> = SwiftUI.State<Value>" in (folder / "TaktApp.swift").read_text()
    for path in folder.glob("*.swift"):
        text = path.read_text()
        assert not re.search(r"@(?:SwiftUI\.)?State\b", text), path.name
        assert "import SwiftUICore" not in text
        assert not re.search(r":\s*Method\b", text), path.name


def test_swiftui_frame_keeps_fixed_and_flexible_overloads_separate():
    arguments = re.compile(r'"(?:\\.|[^"\\])*"|[()]|(\w+)\s*:')
    fixed = {"width", "height"}
    flexible = {"minWidth", "idealWidth", "maxWidth", "minHeight", "idealHeight", "maxHeight"}
    for file in (ROOT / "macOS/Sources/TaktMac").glob("*.swift"):
        source = file.read_text(encoding="utf8")
        for call in re.finditer(r"\.frame\s*\(", source):
            # Only inspect argument labels at the outer level, ignoring nested calls.
            labels = set()
            depth = 0
            for token in arguments.finditer(source, call.end()):
                if token[0] == "(":
                    depth += 1
                elif token[0] == ")":
                    if not depth:
                        break
                    depth -= 1
                elif not depth and token[1]:
                    labels.add(token[1])
            assert not (labels & fixed and labels & flexible), (file.name, source.count("\n", 0, call.start()) + 1, labels)


def test_mac_dictionary_covers_native_labels_only():
    languages = {}
    for lang in ["ru","en"]:
        path = ROOT / "macOS" / "Resources" / f"{lang}.lproj" / "Localizable.strings"
        entries = path.read_text(encoding="utf8").splitlines()
        labels = {}
        for line in entries:
            key,sep,value = line.removesuffix(";").partition(" = ")
            key = json.loads(key)
            assert sep and key not in labels
            labels[key] = json.loads(value)
        languages[lang] = labels
    assert set(languages["ru"]) == set(languages["en"])
    for file in (ROOT/"macOS/Sources").glob("Takt*/*.swift"):
        for line in file.read_text(encoding="utf8").splitlines():
            if line.lstrip().startswith("//"):
                continue
            for label in re.findall(r'"((?:[^"\\\n]|\\.)*[а-яА-ЯёЁ](?:[^"\\\n]|\\.)*)"',line):
                assert json.loads('"'+label+'"') in languages["en"], (file.name,label)
    assert languages["en"]["Закрыть хранилище"]=="Lock vault"
    assert languages["en"]["Заблокировать"]=="Block"


@pytest.mark.parametrize("legacy",[False,True])
def test_checked_native_build_can_be_installed_once_without_rebuilding(tmp_path,monkeypatch,legacy):
    store = tmp_path / ".takt-native"
    folder = store / "candidate-abc"
    folder.mkdir(parents=True)
    current = tmp_path / native.NAME
    build = folder / current.name
    build.mkdir()
    meta = {"version":"0.8.210","revision":10,"commit":"a"*40}
    props = native.info(meta,native.options([]))
    identifier = props["CFBundleIdentifier"]
    signed = native.Verified(props,"","1"*40)
    monkeypatch.setattr(native,"verify",lambda *a:signed)
    monkeypatch.setattr(native,"is_running",lambda:False)
    with pytest.raises(SystemExit):
        native.install_built(store,current,meta,identifier)
    native.record_build(folder,build,meta,identifier)
    if legacy:
        receipt = folder / "checked.json"
        record = json.loads(receipt.read_text())
        receipt.write_text(json.dumps({key:record[key] for key in ("source","code","team")}))
    with pytest.raises(SystemExit):
        native.install_built(store,current,{**meta,"commit":"b"*40},identifier)
    monkeypatch.setattr(native,"verify",lambda *a:signed._replace(code_hash="2"*40))
    with pytest.raises(SystemExit):
        native.install_built(store,current,meta,identifier)
    checks = iter([signed,signed._replace(code_hash="2"*40)])
    monkeypatch.setattr(native,"verify",lambda *a:next(checks))
    with pytest.raises(SystemExit):
        native.install_built(store,current,meta,identifier)
    assert build.is_dir() and not current.exists()
    monkeypatch.setattr(native,"verify",lambda *a:signed)
    native.install_built(store,current,meta,identifier)
    assert current.is_dir() and not build.exists()
    with pytest.raises(SystemExit):
        native.install_built(store,current,meta,identifier)
    for flags in [["--build-only"],["--identity","other"],["--rollback"],["--build-number","1"]]:
        with pytest.raises(SystemExit):
            native.options(["--install-built",*flags])


@pytest.fixture
def local_kit(tmp_path,monkeypatch):
    meta = {"version":"0.8.210","revision":10,"commit":"a"*40}
    props = native.info(meta,native.options([]))
    identifier = props["CFBundleIdentifier"]
    store = tmp_path / ".takt-native"
    current = tmp_path / native.NAME

    def verify(bundle,expected):
        assert expected == identifier
        return native.Verified(props,"",(bundle/"code").read_text())

    def candidate(name,code):
        bundle = store / ("candidate-"+name) / current.name
        bundle.mkdir(parents=True)
        (bundle/"code").write_text(code*40)
        return bundle

    monkeypatch.setattr(native,"verify",verify)
    monkeypatch.setattr(native,"is_running",lambda:False)
    return store,current,meta,identifier,candidate


def test_checked_record_is_never_published_partially(local_kit,monkeypatch):
    store,current,meta,identifier,candidate = local_kit
    app = candidate("only","1")
    receipt = app.parent / "checked.json"

    def interrupt(record,handle):
        handle.write('{"source":')
        handle.flush()
        assert not receipt.exists()
        raise OSError("interrupted write")

    with monkeypatch.context() as patch:
        patch.setattr(native.json,"dump",interrupt)
        with pytest.raises(OSError,match="interrupted write"):
            native.record_build(app.parent,app,meta,identifier)
    assert app.is_dir() and not receipt.exists()
    with pytest.raises(SystemExit,match="--build-only"):
        native.install_built(store,current,meta,identifier)
    assert not current.exists()
    native.record_build(app.parent,app,meta,identifier)
    assert json.loads(receipt.read_text())["code"] == "1"*40
    with pytest.raises(FileExistsError):
        native.record_build(app.parent,app,meta,identifier)


def test_checked_install_recovers_from_older_torn_receipt_only_after_new_build(local_kit):
    store,current,meta,identifier,candidate = local_kit
    incomplete = candidate("interrupted","1")
    receipt = incomplete.parent / "checked.json"
    receipt.write_text('{"source":')
    os.utime(receipt,(100,100))
    with pytest.raises(SystemExit,match="--build-only"):
        native.install_built(store,current,meta,identifier)
    assert not current.exists()
    fresh = candidate("fresh","2")
    native.record_build(fresh.parent,fresh,meta,identifier)
    native.install_built(store,current,meta,identifier)
    assert (current/"code").read_text() == "2"*40
    assert incomplete.is_dir() and not fresh.exists()


@pytest.mark.parametrize("failure",["torn","missing","bad-source","changed","verification"])
def test_checked_install_never_falls_back_from_failed_latest_build(local_kit,monkeypatch,failure):
    store,current,meta,identifier,candidate = local_kit
    old = candidate("old","1")
    native.record_build(old.parent,old,meta,identifier)
    os.utime(old.parent / "checked.json",(100,100))
    fresh = candidate("fresh","2")
    native.record_build(fresh.parent,fresh,meta,identifier)
    receipt = fresh.parent / "checked.json"
    current.mkdir()
    (current/"code").write_text("0"*40)
    expected = "--build-only"
    if failure == "torn":
        receipt.write_text('{"source":')
    elif failure == "missing":
        receipt.write_text(json.dumps({"source":meta["commit"]}))
    elif failure == "bad-source":
        receipt.write_text(json.dumps({"source":"","code":"2"*40,"team":""}))
    elif failure == "changed":
        (fresh/"code").write_text("3"*40)
        expected = "Подпись"
    else:
        expected = "Verification failed"
        verify = native.verify
        def reject_selected(bundle,identifier):
            if bundle == fresh:
                raise SystemExit(expected)
            return verify(bundle,identifier)
        monkeypatch.setattr(native,"verify",reject_selected)
    with pytest.raises(SystemExit,match=expected):
        native.install_built(store,current,meta,identifier)
    assert old.is_dir() and fresh.is_dir() and (current/"code").read_text() == "0"*40
    assert not list(store.glob("previous-*"))


def test_reuse_built_is_only_a_local_build_option():
    assert native.options(["--build-only","--reuse-built","--jobs","2"]).reuse_built
    assert not native.options(["--build-only"]).reuse_built
    for flags in ([],["--install-built"],["--rollback"],["--inspect"],["--extract-to","folder"],
                  ["--build-only","--private-review"],["--build-only","--identity","Developer"],
                  ["--build-only","--build-number","10"],["--build-only","--feed","https://example.org/feed.xml"],
                  ["--build-only","--public-key","key"],["--build-only","--profile","file","--domain","example.org"]):
        with pytest.raises(SystemExit):
            native.options(["--reuse-built",*flags])


class FreshBuildNeeded(Exception):
    """Stop at the first SDK lookup. These tests never build or launch a Mac application."""


@pytest.fixture
def checked_mac(tmp_path,monkeypatch):
    home = tmp_path / "home"
    store = home / "Applications/.takt-native"
    bundle = store / "candidate-abcdefgh" / native.NAME
    contents = bundle / "Contents"
    for name in ("MacOS","Frameworks","Resources"):
        (contents / name).mkdir(parents=True)
    program = contents / "MacOS" / native.BINARY
    program.write_bytes(b"test program")
    program.chmod(0o700)
    (contents / "Resources/Takt.icns").write_bytes(b"test resource")
    meta = {"version":"0.8.210","revision":10,"commit":"a"*40,
            "files":{"src-tauri/icons/icon.icns":native.sha(b"test resource"),
                     "macOS/Sources/TaktMac/Main.swift":native.sha(b"source")}}
    args = native.options(["--build-only","--reuse-built"])
    props = native.info(meta,args)
    (contents / "Info.plist").write_bytes(plistlib.dumps(props))
    monkeypatch.setattr(native.Path,"home",classmethod(lambda cls:home))
    monkeypatch.setattr(native.platform,"machine",lambda:"arm64")
    monkeypatch.setattr(native.platform,"system",lambda:"Darwin")
    monkeypatch.setattr(native.platform,"mac_ver",lambda:("14.0",(),None))
    checks = []

    def run(*command,**kwargs):
        assert command == ("codesign","--verify","--strict","--deep",bundle)
        checks.append("signature")

    def output(*command,**kwargs):
        if command == ("xcrun","--sdk","macosx","--show-sdk-version"):
            raise FreshBuildNeeded()
        if command[:2] == ("codesign","-dv"):
            assert command[-1] == bundle
            checks.append("identity")
            return f"Identifier={native.BUNDLE_ID}\nSignature=adhoc\nCDHash={'1'*40}"
        assert command == ("xcrun","lipo","-archs",program)
        checks.append("architecture")
        return "arm64"

    monkeypatch.setattr(native,"run",run)
    monkeypatch.setattr(native,"output",output)
    monkeypatch.setattr(native,"swap",lambda *a,**kw:pytest.fail("install attempted"))
    native.record_build(bundle.parent,bundle,meta,native.BUNDLE_ID)
    checks.clear()
    return bundle,meta,args,props,checks


def test_reuse_built_revalidates_without_copy_install_or_launch(checked_mac,capsys):
    bundle,meta,args,props,checks = checked_mac
    versions = bundle / "Contents/Frameworks/Sparkle.framework/Versions"
    (versions / "A").mkdir(parents=True)
    (versions / "Current").symlink_to("A",target_is_directory=True)
    store = bundle.parent.parent
    before = (bundle.parent / "checked.json").read_bytes()
    for attempt in range(2):
        native.install(None,meta,args,props)
        lines = capsys.readouterr().out.splitlines()
        assert lines.count("Проверенная сборка "+str(bundle)) == 1
        assert sorted(checks) == ["architecture","identity","signature"]
        checks.clear()
    assert list(store.glob("candidate-*")) == [bundle.parent]
    assert (bundle.parent / "checked.json").read_bytes() == before
    assert bundle.is_dir() and not (store.parent / native.NAME).exists()
    with pytest.raises(FreshBuildNeeded):
        native.install(None,meta,native.options(["--build-only"]),props)


@pytest.mark.parametrize("problem",[
    "no-receipt","torn","code","signer","signature","source","manifest","arch","binary-arch","other-owner",
    "writable","receipt-link","linked-code","resource","version","build-number","profile","review","feed",
    "legacy","linked-framework","extra-resource","malformed-plist",
])
def test_reuse_built_defaults_to_fresh_build_on_uncertainty(checked_mac,monkeypatch,capsys,problem):
    bundle,meta,args,props,checks = checked_mac
    receipt = bundle.parent / "checked.json"
    record = json.loads(receipt.read_text())
    contents = bundle / "Contents"
    if problem == "no-receipt":
        receipt.rename(receipt.with_suffix(".partial"))
    elif problem == "torn":
        receipt.write_text('{"source":')
    elif problem == "legacy":
        receipt.write_text(json.dumps({key:record[key] for key in ("source","code","team")}))
    elif problem == "linked-framework":
        (contents / "Frameworks/External.framework").symlink_to(bundle.parent,target_is_directory=True)
    elif problem == "extra-resource":
        (contents / "Resources/surprise").write_bytes(b"unexpected")
    elif problem == "malformed-plist":
        (contents / "Info.plist").write_bytes(b'<?xml version="1.0"?><plist>')
    elif problem in ("code","arch"):
        record[problem] = "2"*40 if problem == "code" else "x86_64"
        receipt.write_text(json.dumps(record))
    elif problem == "signer":
        record["team"] = "APPLEABCDE"
        receipt.write_text(json.dumps(record))
        monkeypatch.setattr(native,"signing_info",lambda *a:(record["team"],record["code"]))
    elif problem == "signature":
        def reject(*cmd):
            raise subprocess.CalledProcessError(1,cmd)
        monkeypatch.setattr(native,"run",reject)
    elif problem == "source":
        meta["commit"] = "a"*39+"b"
    elif problem == "manifest":
        meta["files"]["macOS/Sources/TaktMac/Main.swift"] = native.sha(b"different")
    elif problem == "binary-arch":
        original = native.output
        monkeypatch.setattr(native,"output",lambda *cmd,**kw:
                            "x86_64" if cmd[:2] == ("xcrun","lipo") else original(*cmd,**kw))
    elif problem == "other-owner":
        # Patch the operation used by the ownership check. Path.lstat need
        # not delegate to Path.stat on newer Python versions.
        lstat = Path.lstat
        def changed_owner(path,*a,**kw):
            result = lstat(path,*a,**kw)
            if path != receipt:
                return result
            fields = list(result)
            fields[4] += 1
            return os.stat_result(fields)
        monkeypatch.setattr(Path,"lstat",changed_owner)
    elif problem == "writable":
        bundle.parent.chmod(0o777)
    elif problem in ("receipt-link","linked-code"):
        item = receipt if problem == "receipt-link" else contents / "MacOS" / native.BINARY
        alternate = item.rename(bundle.parent / "external")
        item.symlink_to(alternate)
    elif problem == "resource":
        (contents / "Resources/Takt.icns").write_bytes(b"changed")
    elif problem == "profile":
        (contents / "embedded.provisionprofile").write_bytes(b"unexpected")
    else:
        modified = dict(props)
        if problem == "version":
            modified["CFBundleShortVersionString"] = "0.8.209"
        elif problem == "build-number":
            modified["CFBundleVersion"] = "20"
        elif problem == "review":
            modified["CFBundleIdentifier"] += ".review"
        else:
            modified["SUFeedURL"] = "https://example.org/other.xml"
        (contents / "Info.plist").write_bytes(plistlib.dumps(modified))
    with pytest.raises(FreshBuildNeeded):
        native.install(None,meta,args,native.info(meta,args))
    assert "Проверенная сборка " not in capsys.readouterr().out
    assert bundle.is_dir()


@pytest.mark.parametrize("review",[False,True])
def test_rollback_after_interruption_between_moves(tmp_path,monkeypatch,review):
    args = native.options(["--rollback"] + (["--private-review"] if review else []))
    meta = {"version":"0.8.210","revision":10,"commit":"a"*40}
    props = native.info(meta,args)
    apps = tmp_path / "Applications"
    store = apps / (".takt-native-review" if review else ".takt-native")
    current = apps / native.application_name(args)
    for index in (1,2,3):
        folder = store / f"previous-{index}"
        folder.mkdir(parents=True)
        if index < 3:
            (folder / current.name).mkdir()
            (folder / current.name / "version").write_text(str(index))
        os.utime(folder,(100*index,100*index))
    other = apps / (".takt-native" if review else ".takt-native-review") / "other"
    data = tmp_path / "Library" / "Application Support" / "Takt" / "draft"
    for marker in (data,other):
        marker.parent.mkdir(parents=True)
        marker.write_text("unchanged")

    def verify(bundle,identifier):
        assert identifier == props["CFBundleIdentifier"]
        return native.Verified(props,"",(bundle/"version").read_text())

    monkeypatch.setattr(native.Path,"home",classmethod(lambda cls:tmp_path))
    monkeypatch.setattr(native.platform,"system",lambda:"Darwin")
    monkeypatch.setattr(native.platform,"machine",lambda:"arm64")
    monkeypatch.setattr(native.platform,"mac_ver",lambda:("14.0",(),None))
    monkeypatch.setattr(native,"verify",verify)
    monkeypatch.setattr(native,"is_running",lambda:False)
    assert not current.exists()
    native.install(None,meta,args,props)
    assert (current/"version").read_text() == "2"
    assert (store/"previous-1"/current.name/"version").read_text() == "1"
    assert not (store/"previous-2"/current.name).exists()
    assert data.read_text() == other.read_text() == "unchanged"
