import importlib.util
import io
import json
from pathlib import Path
import plistlib
import zipfile

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("native_mac", ROOT / "scripts/package-macos-native.py")
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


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
def test_swap_preserves_previous_version_even_if_verification_fails(tmp_path,monkeypatch,fail):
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
    monkeypatch.setattr(native,"verify",check)
    monkeypatch.setattr(native,"is_running",lambda:False)
    if fail:
        with pytest.raises(SystemExit):
            native.swap(candidate,current,tmp_path,"id")
        assert (current/"version").read_text()=="old"
        assert (candidate/"version").read_text()=="fresh"
    else:
        native.swap(candidate,current,tmp_path,"id")
        assert (current/"version").read_text()=="fresh"
        old = next(tmp_path.glob("previous-*/App.app"))
        assert (old/"version").read_text()=="old"
        native.swap(old,current,tmp_path,"id")
        assert (current/"version").read_text()=="old"
